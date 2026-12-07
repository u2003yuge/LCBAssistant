"""Evaluate filled node templates and MAA-style node OCR.

This is an offline diagnostic, not part of the production recognizer. Pixel
inference uses project templates, fixed construction geometry, and OCR models.
Markdown annotations are opened only after all predictions for an image have
been produced, solely to calculate metrics and annotate diagnostic figures.
"""
from __future__ import annotations

import argparse
import json
import math
import re
import sys
import time
from collections import defaultdict
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native import paddleocr_recognizer as maa_ocr  # noqa: E402


SEEDS = {
    "3x5": (438.0, 242.0, 101.0, 101.0),
    "4x5": (438.0, 194.0, 101.0, 101.0),
    "5x6": (387.0, 145.0, 101.0, 100.0),
    "5x7": (337.5, 144.0, 100.75, 101.0),
    "5x8": (286.75, 145.0, 100.75, 99.5),
    "5x9": (236.0, 145.0, 100.75, 100.0),
    "5x10": (121.0, 141.0, 100.75, 100.25),
}
TEMPLATE_LABELS = {
    "icon_incident.png": "不期而遇",
    "icon_battle_normal$0.png": "作战",
    "icon_battle_elite$0.png": "紧急作战",
    "icon_battle_savage$0.png": "“居民”据点",
    "icon_battle_mid_boss_shdbjg.png": "险路恶敌",
    "icon_battle_mid_boss_shsgzd.png": "险路恶敌",
    "icon_battle_mid_boss_shwksc$0.png": "险路恶敌",
    "icon_battle_boss_cadejo$0.png": "险路恶敌",
    "icon_battle_boss_shchmr$0.png": "险路恶敌",
    "icon_battle_boss_shorbb$0.png": "险路恶敌",
    "icon_shop$0.png": "诡意行商",
    "icon_rest.png": "安全的角落",
    "icon_light.png": "羽瞰点",
    "icon_wish.png": "得偿所愿",
    "icon_portal.png": "误入奇境",
    "icon_employ.png": "应急助力",
    "icon_expedition$0.png": "先行一步",
    "icon_scrap_shop.png": "秘境行商",
    "icon_door$0.png": "曲折密道",
    "icon_hide_battle.png": "未知的凶戾",
    "icon_hide_invisible$0.png": "未知的诡秘",
    "icon_empty$0.png": "空节点",
    "icon_sacrifice$0.png": "失与得",
    "icon_story.png": "命运所指",
    "icon_final.png": "险路尽头",
    "icon_duel$0.png": "狭路相逢",
    "icon_evacuate.png": "撤离",
}
EMPTY_NAMES = {"空节点", "林间空地", "空姐点"}
FONT_PATHS = {
    "noto-sans-sc": Path(r"C:\Windows\Fonts\NotoSansSC-VF.ttf"),
    "simhei": Path(r"C:\Windows\Fonts\simhei.ttf"),
    "simsun": Path(r"C:\Windows\Fonts\simsun.ttc"),
}


def decode(path: Path, flags=cv2.IMREAD_COLOR) -> np.ndarray:
    image = cv2.imdecode(np.frombuffer(path.read_bytes(), np.uint8), flags)
    if image is None:
        raise ValueError(f"cannot decode {path}")
    return image


def normalize(image: np.ndarray) -> np.ndarray:
    h, w = image.shape[:2]
    target = 1280 / 720
    aspect = w / max(1, h)
    if aspect > target:
        crop_width = round(h * target)
        left = max(0, (w - crop_width) // 2)
        image = image[:, left:left + crop_width]
    elif aspect < target:
        crop_height = round(w / target)
        top = min(max(0, h - crop_height), max(0, round((h - crop_height) * .72)))
        image = image[top:top + crop_height]
    return cv2.resize(image, (1280, 720), interpolation=cv2.INTER_AREA)


def crop_native_16_9(image: np.ndarray) -> tuple[np.ndarray, float]:
    """Crop like the runtime normalizer but retain source text resolution."""
    h, w = image.shape[:2]
    target = 1280 / 720
    aspect = w / max(1, h)
    if aspect > target:
        crop_width = round(h * target)
        left = max(0, (w - crop_width) // 2)
        image = image[:, left:left + crop_width]
    elif aspect < target:
        crop_height = round(w / target)
        top = min(max(0, h - crop_height), max(0, round((h - crop_height) * .72)))
        image = image[top:top + crop_height]
    return image, image.shape[1] / 1280.0


def strip_bright_title_bar(image: np.ndarray) -> tuple[np.ndarray, int]:
    """Remove a Windows title bar only when a long bright neutral run exists."""
    limit = min(90, image.shape[0] // 8)
    central = image[:limit, image.shape[1] // 10:image.shape[1] * 9 // 10]
    gray = cv2.cvtColor(central, cv2.COLOR_BGR2GRAY).mean(axis=1)
    saturation = cv2.cvtColor(central, cv2.COLOR_BGR2HSV)[:, :, 1].mean(axis=1)
    bright = (gray > 210) & (saturation < 28)
    starts = np.where(bright[:min(12, len(bright))])[0]
    if not len(starts):
        return image, 0
    start = int(starts[0])
    last_good = start
    misses = 0
    for row in range(start, len(bright)):
        if bright[row]:
            last_good = row
            misses = 0
        else:
            misses += 1
            if misses >= 4:
                break
    crop_top = last_good + 1
    if crop_top < 18 or crop_top > 70:
        return image, 0
    return image[crop_top:], crop_top


def aligned_frame(image: np.ndarray, target_width: int | None = None) -> tuple[np.ndarray, float, int]:
    stripped, title_bar = strip_bright_title_bar(image)
    cropped, scale = crop_native_16_9(stripped)
    if target_width:
        target_height = round(target_width * 720 / 1280)
        cropped = cv2.resize(cropped, (target_width, target_height), interpolation=cv2.INTER_AREA)
        scale = target_width / 1280.0
    return cropped, scale, title_bar


def center(seed, row: int, column: int) -> tuple[int, int]:
    origin_x, origin_y, spacing_x, spacing_y = seed
    return round(origin_x + (column - 1) * spacing_x), round(origin_y + (row - 1) * spacing_y)


def normalize_name(value: str) -> str:
    value = str(value or "").replace("**", "").strip().replace("空姐点", "空节点")
    value = value.replace("林间空地", "空节点").replace("终点", "险路尽头")
    return value.replace('"居民"据点', "“居民”据点")


def parse_truth(path: Path) -> list[list[str]]:
    rows = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.lstrip().startswith("-"):
            rows.append([normalize_name(value) for value in line.split("-", 1)[1].strip().split("、")])
    return rows


def levenshtein(left: str, right: str) -> int:
    if len(left) < len(right):
        left, right = right, left
    previous = list(range(len(right) + 1))
    for index, char in enumerate(left, 1):
        current = [index]
        for other_index, other in enumerate(right, 1):
            current.append(min(current[-1] + 1, previous[other_index] + 1,
                               previous[other_index - 1] + (char != other)))
        previous = current
    return previous[-1]


def longest_common_substring(left: str, right: str) -> int:
    previous = [0] * (len(right) + 1)
    best = 0
    for char in left:
        current = [0]
        for index, other in enumerate(right, 1):
            value = previous[index - 1] + 1 if char == other else 0
            current.append(value)
            best = max(best, value)
        previous = current
    return best


def resolve_ocr(raw_text: str, confidence: float, lexicon: list[str]) -> dict:
    compact = re.sub(r"[^\u3400-\u9fffA-Za-z0-9]", "", str(raw_text or ""))
    if not compact:
        return {"raw": raw_text, "prediction": "空节点", "similarity": 1.0, "margin": 1.0,
                "confidence": confidence, "accepted": True, "runnerUp": None}
    ranked = []
    for label in lexicon:
        normalized = re.sub(r"[^\u3400-\u9fffA-Za-z0-9]", "", label)
        similarity = 1.0 - levenshtein(compact, normalized) / max(1, len(compact), len(normalized))
        if compact in normalized or normalized in compact:
            similarity = max(similarity, min(len(compact), len(normalized)) / max(len(compact), len(normalized)))
        common = longest_common_substring(compact, normalized)
        if common >= 2:
            # A two-character node-name stem is already highly discriminative
            # in the controlled BlackFlow lexicon (for example 诡意/恶敌).
            similarity = max(similarity, min(.95, .55 + common * .10))
        ranked.append((similarity, label))
    ranked.sort(reverse=True)
    best = ranked[0]
    runner = ranked[1] if len(ranked) > 1 else (0.0, None)
    accepted = best[0] >= .72 and best[0] - runner[0] >= .12
    return {"raw": raw_text, "prediction": best[1] if accepted else "未知节点",
            "nearest": best[1], "similarity": round(best[0], 4),
            "margin": round(best[0] - runner[0], 4), "confidence": round(float(confidence), 4),
            "accepted": accepted, "runnerUp": runner[1]}


def alpha_crop(rgba: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    alpha = rgba[:, :, 3] if rgba.ndim == 3 and rgba.shape[2] == 4 else np.full(rgba.shape[:2], 255, np.uint8)
    ys, xs = np.where(alpha > 4)
    if not len(xs):
        return rgba[:, :, :3], alpha
    x0, x1, y0, y1 = max(0, xs.min() - 3), min(rgba.shape[1], xs.max() + 4), max(0, ys.min() - 3), min(rgba.shape[0], ys.max() + 4)
    return rgba[y0:y1, x0:x1, :3], alpha[y0:y1, x0:x1]


def perimeter_color(bgr: np.ndarray, alpha: np.ndarray) -> np.ndarray:
    mask = (alpha > 20).astype(np.uint8)
    eroded = cv2.erode(mask, np.ones((9, 9), np.uint8), iterations=1)
    boundary = (mask > 0) & (eroded == 0)
    pixels = bgr[boundary]
    if len(pixels) < 16:
        pixels = bgr[mask > 0]
    return np.median(pixels, axis=0).astype(np.uint8) if len(pixels) else np.array([18, 18, 18], np.uint8)


def fit_rgba(bgr: np.ndarray, alpha: np.ndarray, target: int) -> tuple[np.ndarray, np.ndarray]:
    scale = target / max(bgr.shape[:2])
    size = (max(1, round(bgr.shape[1] * scale)), max(1, round(bgr.shape[0] * scale)))
    return (cv2.resize(bgr, size, interpolation=cv2.INTER_AREA),
            cv2.resize(alpha, size, interpolation=cv2.INTER_AREA))


def draw_centered_text(canvas: np.ndarray, label: str, font_path: Path, top: int) -> np.ndarray:
    rgb = cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB)
    pil = Image.fromarray(rgb)
    draw = ImageDraw.Draw(pil)
    size = 12
    font = ImageFont.truetype(str(font_path), size)
    while size > 7:
        bounds = draw.textbbox((0, 0), label, font=font, stroke_width=1)
        if bounds[2] - bounds[0] <= canvas.shape[1] - 4:
            break
        size -= 1
        font = ImageFont.truetype(str(font_path), size)
    bounds = draw.textbbox((0, 0), label, font=font, stroke_width=1)
    x = (canvas.shape[1] - (bounds[2] - bounds[0])) // 2
    draw.text((x, top), label, font=font, fill=(245, 245, 245), stroke_width=1, stroke_fill=(20, 20, 20))
    return cv2.cvtColor(np.asarray(pil), cv2.COLOR_RGB2BGR)


def synthesize_template(path: Path, label: str, font_name: str | None = None, text_top: int = 66,
                        fill_mode: str = "perimeter", width: int = 92, height: int = 90) -> np.ndarray:
    rgba = decode(path, cv2.IMREAD_UNCHANGED)
    bgr, alpha = alpha_crop(rgba)
    target = 18 if label == "空节点" else (82 if "boss" in path.name or "final" in path.name else 66)
    bgr, alpha = fit_rgba(bgr, alpha, target)
    color = perimeter_color(bgr, alpha) if fill_mode == "perimeter" else np.array([18, 18, 18], np.uint8)
    canvas = np.empty((height, width, 3), np.uint8)
    canvas[:] = color
    x = (width - bgr.shape[1]) // 2
    icon_center_y = 38
    y = icon_center_y - bgr.shape[0] // 2
    y0, y1 = max(0, y), min(height, y + bgr.shape[0])
    x0, x1 = max(0, x), min(width, x + bgr.shape[1])
    src = bgr[y0 - y:y1 - y, x0 - x:x1 - x]
    a = alpha[y0 - y:y1 - y, x0 - x:x1 - x, None].astype(np.float32) / 255.0
    canvas[y0:y1, x0:x1] = np.clip(src * a + canvas[y0:y1, x0:x1] * (1 - a), 0, 255).astype(np.uint8)
    if font_name and label != "空节点":
        canvas = draw_centered_text(canvas, label, FONT_PATHS[font_name], text_top)
    return canvas


def zncc(left: np.ndarray, right: np.ndarray, mask: np.ndarray | None = None) -> float:
    left = left.astype(np.float32)
    right = right.astype(np.float32)
    if mask is not None:
        selected = mask > 0
        left, right = left[selected], right[selected]
    else:
        left, right = left.ravel(), right.ravel()
    left -= left.mean()
    right -= right.mean()
    denominator = np.linalg.norm(left) * np.linalg.norm(right)
    return float(np.dot(left, right) / denominator) if denominator > 1e-6 else 0.0


def template_score(scene: np.ndarray, template: np.ndarray, method: str) -> float:
    scene_gray = cv2.cvtColor(scene, cv2.COLOR_BGR2GRAY)
    template_gray = cv2.cvtColor(template, cv2.COLOR_BGR2GRAY)
    if method == "gray_zncc":
        return zncc(scene_gray, template_gray)
    if method == "center_label_zncc":
        center_mask = np.zeros(scene_gray.shape, np.uint8)
        cv2.circle(center_mask, (scene.shape[1] // 2, 38), 31, 1, -1)
        label_mask = np.zeros(scene_gray.shape, np.uint8)
        label_mask[62:88, 2:-2] = 1
        return .65 * zncc(scene_gray, template_gray, center_mask) + .35 * zncc(scene_gray, template_gray, label_mask)
    scene_edge = cv2.Canny(cv2.GaussianBlur(scene_gray, (3, 3), 0), 45, 125)
    template_edge = cv2.Canny(cv2.GaussianBlur(template_gray, (3, 3), 0), 45, 125)
    if method == "canny_zncc":
        return zncc(scene_edge, template_edge)
    if method == "center_chamfer":
        distance = cv2.distanceTransform(255 - scene_edge, cv2.DIST_L2, 3)
        yy, xx = np.indices(template_edge.shape)
        radial = np.sqrt((xx - template_edge.shape[1] / 2) ** 2 + (yy - 38) ** 2)
        weights = np.where(radial <= 31, 1.0, np.where(yy >= 62, .55, .15))
        selected = template_edge > 0
        if not np.any(selected):
            return -1.0
        mean_distance = float(np.average(distance[selected], weights=weights[selected]))
        return math.exp(-mean_distance / 4.0)
    raise ValueError(method)


def crop_fixed(image: np.ndarray, cx: int, cy: int, width: int = 92, height: int = 90) -> np.ndarray:
    x0, y0 = cx - width // 2, cy - 38
    x1, y1 = x0 + width, y0 + height
    padded = cv2.copyMakeBorder(image, max(0, -y0), max(0, y1 - image.shape[0]), max(0, -x0), max(0, x1 - image.shape[1]), cv2.BORDER_REPLICATE)
    x0 += max(0, -x0); x1 += max(0, -x0); y0 += max(0, -y0); y1 += max(0, -y0)
    return padded[y0:y1, x0:x1]


def text_variants(label_band: np.ndarray) -> dict[str, np.ndarray]:
    gray = cv2.cvtColor(label_band, cv2.COLOR_BGR2GRAY)
    hsv = cv2.cvtColor(label_band, cv2.COLOR_BGR2HSV)
    clahe = cv2.createCLAHE(clipLimit=2.2, tileGridSize=(4, 4)).apply(gray)
    white = (((gray > 115) & (hsv[:, :, 1] < 150)).astype(np.uint8) * 255)
    canny = cv2.Canny(cv2.GaussianBlur(gray, (3, 3), 0), 35, 105)
    dilated = cv2.dilate(canny, cv2.getStructuringElement(cv2.MORPH_RECT, (3, 2)), iterations=1)
    contours, _ = cv2.findContours(dilated, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    boxes = [cv2.boundingRect(contour) for contour in contours]
    boxes = [box for box in boxes if box[2] >= 2 and box[3] >= 3 and box[2] * box[3] >= 8]
    canny_crop = label_band
    if boxes:
        x0 = max(0, min(box[0] for box in boxes) - 2)
        y0 = max(0, min(box[1] for box in boxes) - 2)
        x1 = min(label_band.shape[1], max(box[0] + box[2] for box in boxes) + 3)
        y1 = min(label_band.shape[0], max(box[1] + box[3] for box in boxes) + 3)
        if x1 - x0 >= 8 and y1 - y0 >= 6:
            canny_crop = label_band[y0:y1, x0:x1]
    return {
        "raw": label_band,
        "clahe": cv2.cvtColor(clahe, cv2.COLOR_GRAY2BGR),
        "white-mask": cv2.cvtColor(white, cv2.COLOR_GRAY2BGR),
        "canny-crop": canny_crop,
        "canny-binary": cv2.cvtColor(canny, cv2.COLOR_GRAY2BGR),
    }


def recognize_direct(crop: np.ndarray) -> tuple[str, float]:
    return maa_ocr.recognize_crop(crop) if crop.size else ("", 0.0)


def recognize_db(crop: np.ndarray) -> tuple[str, float, list[dict]]:
    boxes = maa_ocr.detect_boxes(crop)
    pieces = []
    for box in boxes:
        piece = crop[box["y"]:box["y"] + box["height"], box["x"]:box["x"] + box["width"]]
        text, confidence = recognize_direct(piece)
        if text:
            pieces.append((box["x"], text, confidence))
    pieces.sort()
    return "".join(piece[1] for piece in pieces), min((piece[2] for piece in pieces), default=0.0), boxes


def infer_node_ocr(image: np.ndarray, construction: dict, lexicon: list[str]) -> dict:
    seed = SEEDS[f"{construction['rows']}x{construction['columns']}"]
    valid = sorted((node["row"], node["column"]) for node in construction["nodes"])
    output = {"methods": defaultdict(list), "rowBoxes": [], "wholeBoxes": []}

    # MAA's production geometry: one 40px-high OCR strip per row, then assign
    # each DB box to the nearest fixed-grid column.
    for row in range(1, construction["rows"] + 1):
        first_x, cy = center(seed, row, 1)
        last_x, _ = center(seed, row, construction["columns"])
        x0, y0 = round(first_x - 38.5), round(cy + 29 - 20)
        x1 = round(last_x + 38.5)
        strip = image[max(0, y0):min(image.shape[0], y0 + 40), max(0, x0):min(image.shape[1], x1)]
        boxes = maa_ocr.detect_boxes(strip)
        grouped = defaultdict(list)
        for box in boxes:
            piece = strip[box["y"]:box["y"] + box["height"], box["x"]:box["x"] + box["width"]]
            raw, confidence = recognize_direct(piece)
            absolute_x = x0 + box["x"]
            absolute_y = y0 + box["y"]
            column = min(range(1, construction["columns"] + 1), key=lambda col: abs(center(seed, row, col)[0] - (absolute_x + box["width"] / 2)))
            grouped[column].append((absolute_x, raw, confidence))
            output["rowBoxes"].append({"row": row, "column": column, "x": absolute_x, "y": absolute_y,
                                       "width": box["width"], "height": box["height"], "raw": raw,
                                       "confidence": round(confidence, 4), "detectorScore": box["score"]})
        for node_row, node_column in [cell for cell in valid if cell[0] == row]:
            fragments = sorted(grouped.get(node_column, []))
            raw = "".join(fragment[1] for fragment in fragments)
            confidence = min((fragment[2] for fragment in fragments), default=0.0)
            output["methods"]["maa-row-db"].append({"row": node_row, "column": node_column,
                                                       **resolve_ocr(raw, confidence, lexicon)})

    for row, column in valid:
        cx, cy = center(seed, row, column)
        label_band = image[max(0, cy + 15):min(image.shape[0], cy + 51), max(0, cx - 46):min(image.shape[1], cx + 46)]
        variants = text_variants(label_band)
        for method, variant in variants.items():
            raw, confidence = recognize_direct(variant)
            output["methods"][f"node-{method}"].append({"row": row, "column": column,
                                                           **resolve_ocr(raw, confidence, lexicon)})
        raw, confidence, boxes = recognize_db(label_band)
        output["methods"]["node-db"].append({"row": row, "column": column,
                                                **resolve_ocr(raw, confidence, lexicon), "boxes": boxes})

    # Broad OCR visualization: fixed top/map-row/bottom regions. It exposes
    # every detected string but does not feed node classification metrics.
    broad_regions = [("top", 0, 0, 1280, 110), ("bottom", 0, 620, 1280, 100), ("right", 1060, 90, 220, 180)]
    for row in range(1, construction["rows"] + 1):
        _, cy = center(seed, row, 1)
        broad_regions.append((f"map-row-{row}", 70, max(0, cy - 42), 1040, 92))
    for region_id, x, y, width, height in broad_regions:
        region = image[y:y + height, x:x + width]
        for box in maa_ocr.detect_boxes(region):
            piece = region[box["y"]:box["y"] + box["height"], box["x"]:box["x"] + box["width"]]
            raw, confidence = recognize_direct(piece)
            output["wholeBoxes"].append({"region": region_id, "x": x + box["x"], "y": y + box["y"],
                                          "width": box["width"], "height": box["height"], "raw": raw,
                                          "confidence": round(confidence, 4), "detectorScore": box["score"]})
    output["methods"] = dict(output["methods"])
    return output


def infer_templates(image: np.ndarray, construction: dict, template_bank: dict[str, list[dict]],
                    selected_methods: list[str] | None = None) -> dict:
    seed = SEEDS[f"{construction['rows']}x{construction['columns']}"]
    valid = sorted((node["row"], node["column"]) for node in construction["nodes"])
    methods = selected_methods or ["gray_zncc", "center_label_zncc", "canny_zncc", "center_chamfer"]
    predictions = defaultdict(list)
    for row, column in valid:
        cx, cy = center(seed, row, column)
        scene = crop_fixed(image, cx, cy)
        for bank_name, templates in template_bank.items():
            for method in methods:
                ranked = []
                for item in templates:
                    score = template_score(scene, item["image"], method)
                    ranked.append((score, item["label"], item["name"], item.get("font"), item.get("textTop")))
                # Font/position scans and floor-specific boss icons are variants
                # of one semantic class. Rank unique labels, not duplicate files.
                best_by_label = {}
                for candidate in ranked:
                    if candidate[1] not in best_by_label or candidate[0] > best_by_label[candidate[1]][0]:
                        best_by_label[candidate[1]] = candidate
                ranked = sorted(best_by_label.values(), reverse=True)
                best = ranked[0]
                predictions[f"{bank_name}:{method}"].append({
                    "row": row, "column": column, "prediction": best[1], "score": round(best[0], 4),
                    "margin": round(best[0] - ranked[1][0], 4), "template": best[2],
                    "font": best[3], "textTop": best[4],
                    "top3": [{"label": item[1], "score": round(item[0], 4), "template": item[2]}
                             for item in ranked[:3]],
                })
    return dict(predictions)


def infer_hires_ocr(image: np.ndarray, scale: float, construction: dict, lexicon: list[str], prefix: str = "hires-") -> dict:
    """Repeat the strongest OCR branches without downsampling source text."""
    seed = SEEDS[f"{construction['rows']}x{construction['columns']}"]
    valid = sorted((node["row"], node["column"]) for node in construction["nodes"])
    row_key, db_key, canny_key = f"{prefix}maa-row-db", f"{prefix}node-db", f"{prefix}node-canny-crop"
    methods = {row_key: [], db_key: [], canny_key: []}
    timings = defaultdict(float)

    row_predictions = {}
    started = time.perf_counter()
    for row in range(1, construction["rows"] + 1):
        first_x, cy = center(seed, row, 1)
        last_x, _ = center(seed, row, construction["columns"])
        x0 = round((first_x - 38.5) * scale)
        y0 = round((cy + 9) * scale)
        x1 = round((last_x + 38.5) * scale)
        height = round(40 * scale)
        strip = image[max(0, y0):min(image.shape[0], y0 + height), max(0, x0):min(image.shape[1], x1)]
        grouped = defaultdict(list)
        for box in maa_ocr.detect_boxes(strip):
            piece = strip[box["y"]:box["y"] + box["height"], box["x"]:box["x"] + box["width"]]
            raw, confidence = recognize_direct(piece)
            absolute_center_x = x0 + box["x"] + box["width"] / 2
            column = min(range(1, construction["columns"] + 1),
                         key=lambda col: abs(center(seed, row, col)[0] * scale - absolute_center_x))
            grouped[column].append((x0 + box["x"], raw, confidence))
        for node_row, node_column in [cell for cell in valid if cell[0] == row]:
            fragments = sorted(grouped.get(node_column, []))
            raw = "".join(fragment[1] for fragment in fragments)
            confidence = min((fragment[2] for fragment in fragments), default=0.0)
            row_predictions[(node_row, node_column)] = resolve_ocr(raw, confidence, lexicon)
    timings[row_key] = (time.perf_counter() - started) * 1000
    methods[row_key] = [{"row": row, "column": column, **row_predictions[(row, column)]}
                        for row, column in valid]

    for row, column in valid:
        cx, cy = center(seed, row, column)
        x0, x1 = round((cx - 46) * scale), round((cx + 46) * scale)
        y0, y1 = round((cy + 15) * scale), round((cy + 51) * scale)
        label_band = image[max(0, y0):min(image.shape[0], y1), max(0, x0):min(image.shape[1], x1)]
        started = time.perf_counter()
        raw, confidence, boxes = recognize_db(label_band)
        timings[db_key] += (time.perf_counter() - started) * 1000
        methods[db_key].append({"row": row, "column": column,
                                **resolve_ocr(raw, confidence, lexicon), "boxes": boxes})
        canny_crop = text_variants(label_band)["canny-crop"]
        started = time.perf_counter()
        raw, confidence = recognize_direct(canny_crop)
        timings[canny_key] += (time.perf_counter() - started) * 1000
        methods[canny_key].append({"row": row, "column": column,
                                   **resolve_ocr(raw, confidence, lexicon)})
    return {"methods": methods, "methodElapsedMs": {key: round(value, 2) for key, value in timings.items()}}


def make_template_bank() -> tuple[dict[str, list[dict]], list[dict]]:
    node_dir = ROOT / "assets" / "nodes" / "node_color"
    plain, filled, labeled, display = [], [], [], []
    for path in sorted(node_dir.glob("*.png")):
        label = TEMPLATE_LABELS.get(path.name)
        if not label:
            continue
        plain.append({"name": path.name, "label": label,
                      "image": synthesize_template(path, label, fill_mode="dark")})
        filled_image = synthesize_template(path, label, fill_mode="perimeter")
        filled.append({"name": path.name, "label": label, "image": filled_image})
        default_labeled = None
        for font_name, font_path in FONT_PATHS.items():
            if not font_path.exists():
                continue
            for text_top in (63, 66, 69):
                image = synthesize_template(path, label, font_name, text_top, "perimeter")
                labeled.append({"name": path.name, "label": label, "image": image,
                                "font": font_name, "textTop": text_top})
                if font_name == "noto-sans-sc" and text_top == 66:
                    default_labeled = image
        display.append({"name": path.name, "label": label, "filled": filled_image,
                        "labeled": default_labeled if default_labeled is not None else filled_image})
    return {"plain-dark": plain, "perimeter-fill": filled, "perimeter-fill-label": labeled}, display


def score_predictions(predictions: dict[str, list[dict]], truth_rows: list[list[str]]) -> dict:
    expected = [name for row in truth_rows for name in row]
    result = {}
    for method, items in predictions.items():
        count = min(len(expected), len(items))
        top1 = sum(normalize_name(items[index]["prediction"]) == expected[index] for index in range(count))
        top3 = sum(any(normalize_name(candidate["label"]) == expected[index] for candidate in items[index].get("top3", [])) for index in range(count))
        non_empty_indices = [index for index in range(count) if expected[index] != "空节点"]
        non_empty_correct = sum(normalize_name(items[index]["prediction"]) == expected[index] for index in non_empty_indices)
        result[method] = {"correct": top1, "count": count, "accuracy": top1 / max(1, count),
                          "top3Correct": top3, "top3Accuracy": top3 / max(1, count),
                          "nonEmptyCorrect": non_empty_correct, "nonEmptyCount": len(non_empty_indices),
                          "nonEmptyAccuracy": non_empty_correct / max(1, len(non_empty_indices))}
    return result


def score_ocr(methods: dict[str, list[dict]], truth_rows: list[list[str]]) -> dict:
    expected = [name for row in truth_rows for name in row]
    result = {}
    for method, items in methods.items():
        count = min(len(expected), len(items))
        correct = sum(normalize_name(items[index]["prediction"]) == expected[index] for index in range(count))
        non_empty_indices = [index for index in range(count) if expected[index] != "空节点"]
        non_empty_correct = sum(normalize_name(items[index]["prediction"]) == expected[index] for index in non_empty_indices)
        accepted = sum(bool(items[index].get("accepted")) for index in range(count))
        result[method] = {"correct": correct, "count": count, "accuracy": correct / max(1, count),
                          "nonEmptyCorrect": non_empty_correct, "nonEmptyCount": len(non_empty_indices),
                          "nonEmptyAccuracy": non_empty_correct / max(1, len(non_empty_indices)),
                          "accepted": accepted, "acceptedRate": accepted / max(1, count)}
    return result


def fuse_ocr_methods(methods: dict[str, list[dict]]) -> dict[str, list[dict]]:
    """Create truth-independent OCR ensembles for ablation reporting."""
    source_names = [name for name in (
        "maa-row-db", "node-raw", "node-canny-crop", "node-db",
        "hires-maa-row-db", "hires-node-db", "hires-node-canny-crop",
        "aligned-maa-row-db", "aligned-node-db", "aligned-node-canny-crop",
        "aligned-hires-maa-row-db", "aligned-hires-node-db", "aligned-hires-node-canny-crop",
    ) if name in methods]
    if not source_names:
        return {}
    weights = {
        "maa-row-db": 1.0, "node-raw": .8, "node-canny-crop": .9, "node-db": 1.2,
        "hires-maa-row-db": .8, "hires-node-db": 1.3, "hires-node-canny-crop": .9,
        "aligned-maa-row-db": 1.0, "aligned-node-db": 1.25, "aligned-node-canny-crop": .95,
        "aligned-hires-maa-row-db": .85, "aligned-hires-node-db": 1.35,
        "aligned-hires-node-canny-crop": .95,
    }
    count = min(len(methods[name]) for name in source_names)
    majority, weighted = [], []
    for index in range(count):
        records = [(name, methods[name][index]) for name in source_names]
        votes = defaultdict(list)
        for name, record in records:
            prediction = normalize_name(record.get("prediction"))
            if record.get("accepted") and prediction not in {"空节点", "未知节点"}:
                votes[prediction].append((name, record))
        base = next((record for name, record in records if name == "aligned-hires-node-db"),
                    next((record for name, record in records if name == "hires-node-db"), records[0][1]))
        if votes and max(len(items) for items in votes.values()) >= 2:
            label, supporters = max(votes.items(), key=lambda item: (len(item[1]), sum(r.get("similarity", 0) for _, r in item[1])))
            representative = max((record for _, record in supporters),
                                 key=lambda record: (record.get("similarity", 0), record.get("confidence", 0)))
            majority.append({**base, "raw": representative.get("raw", ""),
                             "prediction": label, "accepted": True,
                             "sources": [name for name, _ in supporters], "fusion": "two-vote-rescue"})
        else:
            majority.append({**base, "sources": [], "fusion": "db-base"})

        scores = {"空节点": sum(.8 for name in ("node-db", "hires-node-db", "aligned-node-db", "aligned-hires-node-db")
                                      if name in methods and normalize_name(methods[name][index]["prediction"]) == "空节点")}
        supporters_by_label = defaultdict(list)
        for name, record in records:
            label = normalize_name(record.get("prediction"))
            if not record.get("accepted") or label in {"空节点", "未知节点"}:
                continue
            score = weights.get(name, 1.0) * float(record.get("similarity", 0)) * (.5 + .5 * float(record.get("confidence", 0)))
            scores[label] = scores.get(label, 0.0) + score
            supporters_by_label[label].append(name)
        label = max(scores, key=scores.get)
        weighted.append({**base, "prediction": label, "accepted": True,
                         "sources": supporters_by_label.get(label, []), "fusion": "weighted-evidence",
                         "fusionScore": round(scores[label], 4)})
    return {"fusion-majority": majority, "fusion-weighted-development": weighted}


def pil_font(size: int) -> ImageFont.FreeTypeFont:
    path = FONT_PATHS["noto-sans-sc"] if FONT_PATHS["noto-sans-sc"].exists() else FONT_PATHS["simsun"]
    return ImageFont.truetype(str(path), size)


def draw_text_box(draw: ImageDraw.ImageDraw, xy: tuple[int, int], text: str, font, fill=(255, 255, 255), background=(15, 18, 22, 220)):
    bounds = draw.textbbox(xy, text, font=font, stroke_width=0)
    draw.rectangle((bounds[0] - 2, bounds[1] - 1, bounds[2] + 2, bounds[3] + 1), fill=background)
    draw.text(xy, text, font=font, fill=fill)


def render_whole_ocr(image: np.ndarray, ocr: dict, output: Path) -> None:
    canvas = Image.fromarray(cv2.cvtColor(image, cv2.COLOR_BGR2RGB))
    draw = ImageDraw.Draw(canvas, "RGBA")
    font = pil_font(13)
    for item in ocr["wholeBoxes"]:
        color = (80, 240, 150, 240) if item["raw"] else (255, 100, 100, 220)
        draw.rectangle((item["x"], item["y"], item["x"] + item["width"], item["y"] + item["height"]), outline=color, width=2)
        draw_text_box(draw, (item["x"], max(0, item["y"] - 17)), f"{item['raw'] or '<empty>'} {item['confidence']:.2f}", font, color[:3])
    draw_text_box(draw, (12, 10), f"MAA DB + PaddleOCR: {len(ocr['wholeBoxes'])} text boxes", pil_font(17))
    canvas.save(output)


def render_node_ocr(image: np.ndarray, construction: dict, method_items: list[dict], truth_rows: list[list[str]], output: Path) -> None:
    canvas = Image.fromarray(cv2.cvtColor(image, cv2.COLOR_BGR2RGB))
    draw = ImageDraw.Draw(canvas, "RGBA")
    seed = SEEDS[f"{construction['rows']}x{construction['columns']}"]
    expected = [name for row in truth_rows for name in row]
    font = pil_font(11)
    for index, item in enumerate(method_items):
        cx, cy = center(seed, item["row"], item["column"])
        correct = index < len(expected) and normalize_name(item["prediction"]) == expected[index]
        color = (80, 240, 140, 230) if correct else (255, 95, 95, 230)
        draw.rectangle((cx - 46, cy + 15, cx + 46, cy + 51), outline=color, width=2)
        raw = item.get("raw") or "<empty>"
        draw_text_box(draw, (cx - 46, max(0, cy - 52)), f"{item['row']},{item['column']} {raw} -> {item['prediction']}", font, color[:3])
    draw_text_box(draw, (12, 10), "OCR fusion vs Markdown annotation (green=match, red=mismatch)", pil_font(16))
    canvas.save(output)


def render_node_ocr_comparison(image: np.ndarray, construction: dict, methods: dict[str, list[dict]], output: Path) -> None:
    """Render fixed-grid crops beside independent OCR branch outputs."""
    names = [name for name in ("aligned-node-canny-crop", "aligned-hires-node-canny-crop",
                               "aligned-maa-row-db", "fusion-majority") if name in methods]
    if not names:
        return
    by_name = {name: {(item["row"], item["column"]): item for item in methods[name]} for name in names}
    cells = sorted(by_name[names[0]])
    columns, panel_width, panel_height = 4, 310, 132
    rows = math.ceil(len(cells) / columns)
    sheet = Image.new("RGB", (columns * panel_width, 42 + rows * panel_height), (16, 18, 20))
    draw = ImageDraw.Draw(sheet, "RGBA")
    draw.text((10, 8), "3j_8 fixed-grid crops | MAA/PaddleOCR branch comparison", font=pil_font(18), fill=(240, 244, 248))
    seed = SEEDS[f"{construction['rows']}x{construction['columns']}"]
    display_names = {"aligned-node-canny-crop": "Canny crop",
                     "aligned-hires-node-canny-crop": "Hi-res Canny",
                     "aligned-maa-row-db": "MAA row DB", "fusion-majority": "Fusion"}
    for index, cell in enumerate(cells):
        px = (index % columns) * panel_width
        py = 42 + (index // columns) * panel_height
        cx, cy = center(seed, *cell)
        crop = crop_fixed(image, cx, cy)
        crop_pil = Image.fromarray(cv2.cvtColor(crop, cv2.COLOR_BGR2RGB)).resize((110, 108), Image.Resampling.LANCZOS)
        sheet.paste(crop_pil, (px + 4, py + 18))
        draw.text((px + 5, py + 1), f"r{cell[0]} c{cell[1]}", font=pil_font(12), fill=(190, 205, 220))
        for line, name in enumerate(names):
            item = by_name[name][cell]
            raw = item.get("raw") or "<empty>"
            predicted = item.get("prediction", "未知节点")
            color = (115, 232, 166) if item.get("accepted") else (245, 190, 95)
            draw.text((px + 120, py + 8 + line * 28), display_names[name], font=pil_font(10), fill=(165, 180, 195))
            draw.text((px + 120, py + 20 + line * 28), f"{raw} -> {predicted}", font=pil_font(11), fill=color)
    sheet.save(output)


def render_template_sheet(display: list[dict], output: Path) -> None:
    columns, panel, cell_height = 4, 150, 125
    rows = math.ceil(len(display) / columns)
    sheet = Image.new("RGB", (columns * panel, 34 + rows * cell_height), (14, 14, 14))
    draw = ImageDraw.Draw(sheet)
    draw.text((8, 7), "perimeter-filled node_color | synthetic label", font=pil_font(15), fill=(245, 245, 245))
    for index, item in enumerate(display):
        x = (index % columns) * panel
        y = 34 + (index // columns) * cell_height
        left = cv2.resize(item["filled"], (70, 68), interpolation=cv2.INTER_AREA)
        right = cv2.resize(item["labeled"], (70, 68), interpolation=cv2.INTER_AREA)
        sheet.paste(Image.fromarray(cv2.cvtColor(left, cv2.COLOR_BGR2RGB)), (x + 4, y))
        sheet.paste(Image.fromarray(cv2.cvtColor(right, cv2.COLOR_BGR2RGB)), (x + 76, y))
        draw.text((x + 4, y + 72), item["label"], font=pil_font(12), fill=(240, 240, 240))
        short = item["name"].replace("icon_", "")
        draw.text((x + 4, y + 91), short[:22], font=ImageFont.truetype(str(FONT_PATHS["noto-sans-sc"]), 9), fill=(180, 200, 220))
    sheet.save(output)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("dataset", type=Path, nargs="?", default=ROOT.parent / "示例")
    parser.add_argument("--output", type=Path, default=ROOT.parent / "outputs")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)

    catalog = json.loads((ROOT / "config" / "map-constructions.json").read_text(encoding="utf-8"))
    constructions = {item["id"]: item for item in catalog["constructions"]}
    lexicon = sorted({normalize_name(value) for value in TEMPLATE_LABELS.values() if normalize_name(value) != "空节点"})
    template_bank, template_display = make_template_bank()
    render_template_sheet(template_display, args.output / "filled-node-color-templates.png")

    inference_records = []
    image_paths = [path for path in sorted(args.dataset.glob("*.png")) if path.with_suffix(".md").exists()]
    for image_path in image_paths:
        construction_match = re.match(r"([1-6][a-j])", image_path.stem)
        construction = constructions.get(construction_match.group(1) if construction_match else "")
        if not construction or f"{construction['rows']}x{construction['columns']}" not in SEEDS:
            continue
        raw_image = decode(image_path)
        image = normalize(raw_image)
        native_image, native_scale = crop_native_16_9(raw_image)
        aligned_image, _, title_bar = aligned_frame(raw_image, 1280)
        aligned_native, aligned_native_scale, _ = aligned_frame(raw_image)
        started = time.perf_counter()
        template_predictions = infer_templates(image, construction, template_bank)
        aligned_best = infer_templates(aligned_image, construction,
                                       {"aligned-perimeter-fill-label": template_bank["perimeter-fill-label"]},
                                       ["center_chamfer"])
        template_predictions.update(aligned_best)
        template_elapsed = (time.perf_counter() - started) * 1000
        started = time.perf_counter()
        ocr = infer_node_ocr(image, construction, lexicon)
        hires_ocr = infer_hires_ocr(native_image, native_scale, construction, lexicon)
        ocr["methods"].update(hires_ocr["methods"])
        ocr["hiresMethodElapsedMs"] = hires_ocr["methodElapsedMs"]
        aligned_ocr = infer_hires_ocr(aligned_image, 1.0, construction, lexicon, "aligned-")
        aligned_hires_ocr = infer_hires_ocr(aligned_native, aligned_native_scale, construction, lexicon, "aligned-hires-")
        ocr["methods"].update(aligned_ocr["methods"])
        ocr["methods"].update(aligned_hires_ocr["methods"])
        ocr["alignedMethodElapsedMs"] = aligned_ocr["methodElapsedMs"]
        ocr["alignedHiresMethodElapsedMs"] = aligned_hires_ocr["methodElapsedMs"]
        ocr["methods"].update(fuse_ocr_methods(ocr["methods"]))
        ocr_elapsed = (time.perf_counter() - started) * 1000

        # Truth is deliberately opened only after both inference branches are complete.
        truth_rows = parse_truth(image_path.with_suffix(".md"))
        template_metrics = score_predictions(template_predictions, truth_rows)
        ocr_metrics = score_ocr(ocr["methods"], truth_rows)
        inference_records.append({"image": image_path.name, "construction": construction["id"],
                                  "nodeCount": len(construction["nodes"]),
                                  "detectedTitleBarPixels": title_bar,
                                  "templateElapsedMs": round(template_elapsed, 2),
                                  "ocrElapsedMs": round(ocr_elapsed, 2),
                                  "templateMetrics": template_metrics, "ocrMetrics": ocr_metrics,
                                  "templatePredictions": template_predictions, "ocr": ocr})
        if image_path.stem == "3j_8":
            aligned_visual_ocr = infer_node_ocr(aligned_image, construction, lexicon)
            render_whole_ocr(aligned_image, aligned_visual_ocr, args.output / "3j8-maa-all-text-ocr.png")
            render_node_ocr(aligned_image, construction, ocr["methods"]["fusion-weighted-development"], truth_rows,
                            args.output / "3j8-node-ocr-fusion-vs-annotation.png")
            render_node_ocr_comparison(aligned_image, construction, ocr["methods"],
                                       args.output / "3j8-node-ocr-variants.png")

    def aggregate(section: str) -> dict:
        sums = defaultdict(lambda: {"correct": 0, "count": 0, "top3Correct": 0, "nonEmptyCorrect": 0, "nonEmptyCount": 0})
        for record in inference_records:
            for method, metrics in record[section].items():
                for key in sums[method]:
                    sums[method][key] += int(metrics.get(key, 0))
        return {method: {**values,
                         "accuracy": values["correct"] / max(1, values["count"]),
                         "top3Accuracy": values["top3Correct"] / max(1, values["count"]),
                         "nonEmptyAccuracy": values["nonEmptyCorrect"] / max(1, values["nonEmptyCount"])}
                for method, values in sums.items()}

    result = {
        "experiment": "perimeter-filled/synthetic-label node templates + MAA row OCR + per-node OCR variants",
        "evaluationScope": "node semantics conditional on the known configured construction; annotations loaded after inference",
        "sampleCount": len(inference_records),
        "nodeCount": sum(record["nodeCount"] for record in inference_records),
        "aggregateTemplateMetrics": aggregate("templateMetrics"),
        "aggregateOcrMetrics": aggregate("ocrMetrics"),
        "meanTemplateElapsedMs": round(np.mean([record["templateElapsedMs"] for record in inference_records]), 2) if inference_records else 0,
        "meanOcrElapsedMs": round(np.mean([record["ocrElapsedMs"] for record in inference_records]), 2) if inference_records else 0,
        "records": inference_records,
    }
    result_path = args.output / "filled-node-ocr-experiment-results.json"
    result_path.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({key: result[key] for key in ("sampleCount", "nodeCount", "aggregateTemplateMetrics", "aggregateOcrMetrics", "meanTemplateElapsedMs", "meanOcrElapsedMs")}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
