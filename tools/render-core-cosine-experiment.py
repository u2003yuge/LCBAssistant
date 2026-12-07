"""Offline core-region cosine experiment; never imported by runtime recognizer."""
from __future__ import annotations
import json, sys, time
from pathlib import Path
import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
DATA = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT.parent / "outputs" / "3j8-recognition.json"
OUT = Path(sys.argv[2]) if len(sys.argv) > 2 else ROOT.parent / "outputs"
OUT.mkdir(parents=True, exist_ok=True)

def decode(path, flags=cv2.IMREAD_UNCHANGED):
    return cv2.imdecode(np.frombuffer(Path(path).read_bytes(), np.uint8), flags)

def letterbox(image, mask, size=56):
    h, w = image.shape[:2]
    scale = min((size - 2) / max(1, w), (size - 2) / max(1, h))
    nw, nh = max(1, round(w * scale)), max(1, round(h * scale))
    image = cv2.resize(image, (nw, nh), interpolation=cv2.INTER_AREA)
    mask = cv2.resize(mask, (nw, nh), interpolation=cv2.INTER_AREA)
    out = np.zeros((size, size, 3), np.float32)
    alpha = np.zeros((size, size), np.float32)
    x0, y0 = (size - nw) // 2, (size - nh) // 2
    out[y0:y0 + nh, x0:x0 + nw] = image.astype(np.float32)
    alpha[y0:y0 + nh, x0:x0 + nw] = mask.astype(np.float32) / 255.0
    return out, alpha

def prepare_template(path):
    image = decode(path)
    if image is None:
        return None
    if image.ndim == 3 and image.shape[2] == 4:
        alpha = image[:, :, 3]
        ys, xs = np.where(alpha > 8)
        if len(xs):
            image = image[ys.min():ys.max() + 1, xs.min():xs.max() + 1, :3]
            alpha = alpha[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    else:
        alpha = np.full(image.shape[:2], 255, np.uint8)
    return letterbox(image, alpha)

def features(image, mask):
    bgr = np.clip(image, 0, 255).astype(np.uint8)
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255.0
    dx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    dy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    magnitude = cv2.magnitude(dx, dy)
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV).astype(np.float32)
    h, w = gray.shape
    yy, xx = np.mgrid[:h, :w].astype(np.float32)
    radial = np.clip(1 - np.hypot(xx - (w - 1) / 2, yy - (h - 1) / 2) / (w * .62), 0, 1)
    weight = np.clip(mask, 0, 1) * (.28 + .72 * radial)
    vectors = []
    for channel in (gray, magnitude, hsv[:, :, 1] / 255.0, hsv[:, :, 2] / 255.0):
        mean = float((channel * weight).sum() / max(1e-6, weight.sum()))
        centered = (channel - mean) * weight
        deviation = float(np.sqrt((centered * centered).sum() / max(1e-6, weight.sum()))) or 1.0
        vectors.append((centered / deviation).ravel())
    vector = np.concatenate(vectors).astype(np.float32)
    norm = float(np.linalg.norm(vector))
    return vector / norm if norm > 1e-6 else vector

data = json.loads(DATA.read_text(encoding="utf-8"))
source = decode(data["input"], cv2.IMREAD_COLOR)
crop = data.get("normalized", {}).get("crop", {})
ox, oy = int(crop.get("x", 0)), int(crop.get("y", 0))
ow, oh = int(crop.get("width", source.shape[1])), int(crop.get("height", source.shape[0]))
game = cv2.resize(source[oy:oy + oh, ox:ox + ow], (1280, 720), interpolation=cv2.INTER_AREA)
map_x, map_y, map_w, map_h = 79, 95, 1022, 504
map_roi = game[map_y:map_y + map_h, map_x:map_x + map_w]

templates = {}
for path in sorted((ROOT / "assets" / "nodes" / "node_color").glob("*.png")):
    if "focus_view" in path.name or "current_marker" in path.name:
        continue
    prepared = prepare_template(path)
    if prepared is not None:
        image, alpha = prepared
        templates[path.name] = {"image": image, "alpha": alpha, "vector": features(image, alpha)}

grid_nodes = data.get("map", {}).get("nodes", []) or data.get("observation", {}).get("map", {}).get("nodes", [])
records = []
started = time.perf_counter()
for node in grid_nodes:
    point = node.get("point", {})
    cx, cy = float(point.get("x", 0)) - map_x, float(point.get("y", 0)) - map_y
    side = 72
    x0, y0 = max(0, int(round(cx - side / 2))), max(0, int(round(cy - side / 2)))
    x1, y1 = min(map_w, x0 + side), min(map_h, y0 + side)
    patch = map_roi[y0:y1, x0:x1]
    canvas = np.zeros((side, side, 3), np.uint8)
    canvas[:patch.shape[0], :patch.shape[1]] = patch
    scene, scene_mask = letterbox(canvas, np.full((side, side), 255, np.uint8))
    sh, sw = scene_mask.shape
    yy, xx = np.mgrid[:sh, :sw].astype(np.float32)
    scene_mask = np.clip((sw * .50 - np.hypot(xx - (sw - 1) / 2, yy - (sh - 1) / 2)) / (sw * .18), 0, 1)
    scene_vector = features(scene, scene_mask)
    scores = sorted(({"template": name, "cosine": round(float(np.dot(scene_vector, item["vector"])), 5)} for name, item in templates.items()), key=lambda item: item["cosine"], reverse=True)
    records.append({"id": node.get("id"), "row": node.get("row"), "column": node.get("column"), "roi": {"x": x0, "y": y0, "width": side, "height": side}, "top3": scores[:3]})
elapsed = (time.perf_counter() - started) * 1000

overlay = map_roi.copy()
for record in records:
    rx, ry = record["roi"]["x"], record["roi"]["y"]
    cv2.rectangle(overlay, (rx, ry), (rx + 72, ry + 72), (80, 220, 255), 1)
    best = record["top3"][0] if record["top3"] else {"template": "unknown", "cosine": 0}
    cv2.putText(overlay, f"{record['row']},{record['column']} {best['template'][:12]} {best['cosine']:.2f}", (rx, max(12, ry - 3)), cv2.FONT_HERSHEY_SIMPLEX, .30, (255, 255, 255), 1, cv2.LINE_AA)
frame = game.copy(); frame[map_y:map_y + map_h, map_x:map_x + map_w] = overlay
cv2.putText(frame, f"Core cosine experiment | nodes={len(records)} elapsed={elapsed:.1f} ms", (16, 28), cv2.FONT_HERSHEY_SIMPLEX, .52, (255, 255, 255), 2, cv2.LINE_AA)
cv2.putText(frame, "cyan=72px center ROI; masked mean-centered gray/gradient/HSV cosine", (16, 51), cv2.FONT_HERSHEY_SIMPLEX, .38, (190, 230, 255), 1, cv2.LINE_AA)
result = {"algorithm": "72px fixed-grid center crop -> alpha-core letterbox -> masked mean-centered cosine(gray,Sobel,HSV)", "input": str(data["input"]), "templateCount": len(templates), "gridNodeCount": len(records), "elapsedMs": round(elapsed, 2), "nodes": records}
(OUT / "3j8-core-cosine-results.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
cv2.imwrite(str(OUT / "3j8-core-cosine.png"), frame)
print(json.dumps({"overlay": str(OUT / "3j8-core-cosine.png"), "summary": str(OUT / "3j8-core-cosine-results.json"), "templateCount": len(templates), "gridNodeCount": len(records), "elapsedMs": round(elapsed, 2)}, ensure_ascii=False, indent=2))
