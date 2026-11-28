"""Fixed-grid node marker recognition.

The runtime consumes only frame pixels, fitted node centres/pitch, shipped
configuration and shipped models. Dataset annotations and sample filenames
are deliberately absent from this module.
"""
from functools import lru_cache
import json
import os
from pathlib import Path
import sys
import time

import cv2
import numpy as np


FEATURE_VERSION = "upper-right-hog-luma-chroma@1"
HOG = cv2.HOGDescriptor((48, 48), (16, 16), (8, 8), (8, 8), 9)
CLAHE = cv2.createCLAHE(2.0, (4, 4))


def project_root():
    configured = os.environ.get("LCB_PROJECT_ROOT")
    if configured:
        return Path(configured)
    candidates = [Path.cwd(), Path(__file__).resolve().parents[2]]
    if getattr(sys, "frozen", False):
        executable = Path(sys.executable).resolve()
        candidates.extend(executable.parents)
    return next((path for path in candidates
                 if (path / "config" / "node-marker-recognition.json").exists()),
                candidates[0])


def asset_root():
    configured = os.environ.get("LCB_ASSET_ROOT")
    if configured and Path(configured).exists():
        return Path(configured)
    model = os.environ.get("LCB_PADDLEOCR_REC")
    if model:
        # For .../assets/recognition/ocr/maa/rec/inference.onnx this is the
        # assets directory itself. Electron sets this path in packaged mode.
        candidate = Path(model).parents[4]
        if candidate.exists():
            return candidate
    candidates = [Path.cwd() / "assets", project_root() / "assets"]
    if getattr(sys, "frozen", False):
        executable = Path(sys.executable).resolve()
        # PyInstaller onedir: cv/lcb-paddleocr-recognizer/*.exe, while shipped
        # replaceable assets live at cv/assets.
        candidates.insert(0, executable.parent.parent / "assets")
    return next((path for path in candidates if path.exists()), candidates[0])


@lru_cache(maxsize=1)
def config():
    path = project_root() / "config" / "node-marker-recognition.json"
    if not path.exists():
        packaged = asset_root() / "recognition" / "node_markers" / "config.json"
        path = packaged
    return json.loads(path.read_text(encoding="utf-8"))


@lru_cache(maxsize=4)
def load_model(relative):
    path = asset_root() / relative
    if not path.exists():
        return None
    # OpenCV filename APIs on Windows can misread paths outside the ANSI code page.
    storage = cv2.FileStorage(path.read_text(encoding="utf-8"), cv2.FILE_STORAGE_READ | cv2.FILE_STORAGE_MEMORY)
    try:
        model = cv2.ml.SVM_create()
        model.read(storage.getFirstTopLevelNode())
        return model
    finally:
        storage.release()


def extract_patch(image, center, pitch, settings=None):
    settings = settings or config()["roi"]
    dx, dy = settings["centerOffsetPitch"]
    side = float(settings["sidePitch"]) * float(pitch)
    cx, cy = center[0] + dx * pitch, center[1] + dy * pitch
    x0, y0 = round(cx - side / 2), round(cy - side / 2)
    x1, y1 = round(cx + side / 2), round(cy + side / 2)
    if x0 < 0 or y0 < 0 or x1 > image.shape[1] or y1 > image.shape[0] or x1 <= x0 or y1 <= y0:
        return None, [x0, y0, max(0, x1 - x0), max(0, y1 - y0)]
    size = int(settings.get("normalizedSize", 48))
    patch = cv2.resize(image[y0:y1, x0:x1], (size, size), interpolation=cv2.INTER_AREA)
    return patch, [x0, y0, x1 - x0, y1 - y0]


def feature_vector(patch):
    if patch is None or patch.size == 0:
        return None
    if patch.shape[:2] != (48, 48):
        patch = cv2.resize(patch, (48, 48), interpolation=cv2.INTER_AREA)
    gray = cv2.cvtColor(patch, cv2.COLOR_BGR2GRAY)
    equalized = CLAHE.apply(gray)
    hog = HOG.compute(equalized).reshape(-1)
    hsv = cv2.cvtColor(patch, cv2.COLOR_BGR2HSV)
    low = np.concatenate((
        cv2.resize(gray, (8, 8), interpolation=cv2.INTER_AREA).reshape(-1) / 255.0,
        cv2.resize(hsv[:, :, 1], (4, 4), interpolation=cv2.INTER_AREA).reshape(-1) / 255.0,
    ))
    return np.concatenate((hog, low)).astype(np.float32)


def raw_score(model, feature, positive_label=1):
    _, raw = model.predict(feature.reshape(1, -1), flags=cv2.ml.STAT_MODEL_RAW_OUTPUT)
    _, label = model.predict(feature.reshape(1, -1))
    value = abs(float(raw[0, 0]))
    # OpenCV's binary SVM raw sign depends on its internal class ordering.
    return value if int(label[0, 0]) == positive_label else -value


def recognize_node_markers(image, centers, pitch):
    started = time.perf_counter()
    cfg = config()
    presence = load_model(cfg["training"]["presenceModel"])
    identity = load_model(cfg["training"]["identityModel"])
    if presence is None:
        return {"available": False, "algorithm": FEATURE_VERSION,
                "reason": "node marker presence model is unavailable", "markers": [], "elapsedMs": 0.0}
    threshold = float(cfg.get("presenceThreshold", .9))
    band = float(cfg.get("ambiguousBand", .12))
    class_ids = cfg["training"].get("identityClasses", {})
    metadata = {item["id"]: item for item in cfg.get("markers", [])}
    predictions = []
    for node_id, center in centers.items():
        patch, roi = extract_patch(image, center, pitch, cfg["roi"])
        feature = feature_vector(patch)
        if feature is None:
            predictions.append({"nodeId": node_id, "status": "unknown", "markerId": None,
                                "candidates": [], "presenceScore": None, "roi": roi})
            continue
        score = raw_score(presence, feature)
        if score < threshold - band:
            continue
        if score < threshold + band or identity is None:
            predictions.append({"nodeId": node_id, "status": "ambiguous", "markerId": None,
                                "candidates": [], "presenceScore": round(score, 5), "roi": roi})
            continue
        _, identity_label = identity.predict(feature.reshape(1, -1))
        marker_id = class_ids.get(str(int(identity_label[0, 0])))
        candidates = [marker_id] if marker_id else []
        status = "confirmed" if marker_id else "unknown"
        # 02 and 03 have byte-identical supplied artwork. Preserve both as the
        # honest pixel-level result even though reviewed-931 labels call it 02.
        if marker_id == "rogue_6_bubble_02":
            candidates = ["rogue_6_bubble_02", "rogue_6_bubble_03"]
            status, marker_id = "ambiguous", None
        predictions.append({"nodeId": node_id, "status": status, "markerId": marker_id,
                            "displayName": metadata.get(marker_id, {}).get("displayName") if marker_id else None,
                            "candidates": candidates, "presenceScore": round(score, 5), "roi": roi,
                            "evidence": FEATURE_VERSION})
    return {"available": True, "algorithm": FEATURE_VERSION,
            "scope": cfg["training"].get("scope"), "markers": predictions,
            "elapsedMs": round((time.perf_counter() - started) * 1000, 2)}
