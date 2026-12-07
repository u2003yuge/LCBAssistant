"""Visualize small-anchor-box node matching with multiple similarity measures.

This is an offline diagnostic. It never reads annotations or sample names while
matching and is not imported by the runtime recognizer.
"""
from __future__ import annotations
import json, sys, time
from pathlib import Path
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
DATA = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT.parent / "outputs" / "3j8-recognition.json"
OUT = Path(sys.argv[2]) if len(sys.argv) > 2 else ROOT.parent / "outputs"
OUT.mkdir(parents=True, exist_ok=True)
SIZE = 56
TEMPLATE_KIND = {
    "icon_incident.png": "不期而遇", "icon_battle_normal$0.png": "作战", "icon_battle_elite$0.png": "紧急作战",
    "icon_battle_mid_boss_shdbjg.png": "险路恶敌", "icon_battle_mid_boss_shsgzd.png": "险路恶敌", "icon_battle_mid_boss_shwksc$0.png": "险路恶敌",
    "icon_shop$0.png": "诡意行商", "icon_rest.png": "安全的角落", "icon_light.png": "羽瞰点", "icon_wish.png": "得偿所愿",
    "icon_portal.png": "误入奇境", "icon_employ.png": "应急助力", "icon_battle_savage$0.png": "居民据点", "icon_expedition$0.png": "先行一步",
    "icon_scrap_shop.png": "秘境行商", "icon_door$0.png": "曲折密道", "icon_hide_battle.png": "未知的凶戾", "icon_hide_invisible$0.png": "未知的诡秘", "icon_empty$0.png": "空节点",
}

def decode(path, flags=cv2.IMREAD_UNCHANGED):
    return cv2.imdecode(np.frombuffer(Path(path).read_bytes(), np.uint8), flags)

def letterbox(image, mask, size=SIZE):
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

def template(path):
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
    image, alpha = letterbox(image, alpha)
    return {"image": image, "mask": alpha, "gray": cv2.cvtColor(image.astype(np.uint8), cv2.COLOR_BGR2GRAY).astype(np.float32) / 255.0}

def channels(image):
    bgr = np.clip(image, 0, 255).astype(np.uint8)
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255.0
    dx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    dy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    grad = cv2.magnitude(dx, dy)
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV).astype(np.float32)
    return gray, grad, hsv[:, :, 1] / 255.0, hsv[:, :, 2] / 255.0

def weighted_zscore(channel, weight):
    mean = float((channel * weight).sum() / max(1e-6, weight.sum()))
    centered = (channel - mean) * weight
    deviation = float(np.sqrt((centered * centered).sum() / max(1e-6, weight.sum()))) or 1.0
    return centered / deviation

def cosine(left, right, weight):
    a = (left * weight).ravel().astype(np.float32)
    b = (right * weight).ravel().astype(np.float32)
    na, nb = float(np.linalg.norm(a)), float(np.linalg.norm(b))
    return float(np.dot(a, b) / (na * nb)) if na > 1e-6 and nb > 1e-6 else -1.0

def ssim(left, right, weight):
    a, b = left.astype(np.float32), right.astype(np.float32)
    w = weight.astype(np.float32)
    mean_a = float((a * w).sum() / max(1e-6, w.sum()))
    mean_b = float((b * w).sum() / max(1e-6, w.sum()))
    da, db = a - mean_a, b - mean_b
    variance_a = float(((da * da) * w).sum() / max(1e-6, w.sum()))
    variance_b = float(((db * db) * w).sum() / max(1e-6, w.sum()))
    covariance = float(((da * db) * w).sum() / max(1e-6, w.sum()))
    c1, c2 = .01 ** 2, .03 ** 2
    value = ((2 * mean_a * mean_b + c1) * (2 * covariance + c2)) / ((mean_a * mean_a + mean_b * mean_b + c1) * (variance_a + variance_b + c2))
    return float(np.clip(value, -1, 1))

def make_scene(patch):
    scene, _ = letterbox(patch, np.full(patch.shape[:2], 255, np.uint8))
    h, w = scene.shape[:2]
    yy, xx = np.mgrid[:h, :w].astype(np.float32)
    radial = np.clip((w * .50 - np.hypot(xx - (w - 1) / 2, yy - (h - 1) / 2)) / (w * .22), 0, 1)
    return scene, radial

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
    item = template(path)
    if item is not None:
        templates[path.name] = item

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
    scene, scene_mask = make_scene(patch)
    scene_channels = channels(scene)
    scores = []
    for name, item in templates.items():
        tmpl_channels = channels(item["image"])
        weight = np.minimum(scene_mask, np.maximum(item["mask"], .15))
        z_scene = weighted_zscore(scene_channels[0], weight)
        z_tmpl = weighted_zscore(tmpl_channels[0], weight)
        gray_cos = cosine(z_scene, z_tmpl, weight)
        grad_cos = cosine(weighted_zscore(scene_channels[1], weight), weighted_zscore(tmpl_channels[1], weight), weight)
        color_cos = .5 * (cosine(weighted_zscore(scene_channels[2], weight), weighted_zscore(tmpl_channels[2], weight), weight) + cosine(weighted_zscore(scene_channels[3], weight), weighted_zscore(tmpl_channels[3], weight), weight))
        ssim_score = ssim(scene_channels[0], tmpl_channels[0], weight)
        zncc = gray_cos
        normalize = lambda value: (float(value) + 1) / 2
        combined = .35 * normalize(zncc) + .25 * normalize(ssim_score) + .18 * normalize(grad_cos) + .12 * normalize(color_cos) + .10 * normalize(gray_cos)
        scores.append({"template": name, "kind": TEMPLATE_KIND.get(name, "未知"), "combined": round(combined, 5), "zncc": round(zncc, 5), "ssim": round(ssim_score, 5), "gradientCosine": round(grad_cos, 5), "colorCosine": round(color_cos, 5), "grayCosine": round(gray_cos, 5)})
    scores.sort(key=lambda item: item["combined"], reverse=True)
    records.append({"id": node.get("id"), "row": node.get("row"), "column": node.get("column"), "roi": {"x": x0, "y": y0, "width": side, "height": side}, "top3": scores[:3]})
elapsed = (time.perf_counter() - started) * 1000

overlay = map_roi.copy()
for record in records:
    rx, ry = record["roi"]["x"], record["roi"]["y"]
    cv2.rectangle(overlay, (rx, ry), (rx + 72, ry + 72), (40, 220, 255), 2)
    best = record["top3"][0] if record["top3"] else {"template": "unknown", "combined": 0}
    cv2.putText(overlay, f"{record['row']},{record['column']} {best.get('kind', '未知')}", (rx, max(12, ry - 14)), cv2.FONT_HERSHEY_SIMPLEX, .31, (255, 255, 255), 1, cv2.LINE_AA)
    cv2.putText(overlay, f"S={best['combined']:.2f} Z={best['zncc']:.2f} SS={best['ssim']:.2f}", (rx, max(24, ry - 2)), cv2.FONT_HERSHEY_SIMPLEX, .28, (255, 230, 160), 1, cv2.LINE_AA)
frame = game.copy(); frame[map_y:map_y + map_h, map_x:map_x + map_w] = overlay
try:
    font = ImageFont.truetype("C:/Windows/Fonts/msyh.ttc", 13)
except OSError:
    font = ImageFont.load_default()
pil_frame = Image.fromarray(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))
draw = ImageDraw.Draw(pil_frame)
for record in records:
    rx, ry = record["roi"]["x"], record["roi"]["y"]
    best = record["top3"][0] if record["top3"] else {"kind": "未知", "combined": 0}
    draw.text((map_x + rx + 2, map_y + max(0, ry - 16)), f"{record['row']},{record['column']} {best.get('kind', '未知')}", font=font, fill=(255, 255, 255), stroke_width=1, stroke_fill=(20, 20, 20))
frame = cv2.cvtColor(np.asarray(pil_frame), cv2.COLOR_RGB2BGR)
cv2.putText(frame, f"Small ROI similarity | nodes={len(records)} templates={len(templates)} elapsed={elapsed:.1f} ms", (16, 28), cv2.FONT_HERSHEY_SIMPLEX, .52, (255, 255, 255), 2, cv2.LINE_AA)
cv2.putText(frame, "cyan=72px anchor box; S=fused, Z=zero-mean cosine/ZNCC, SS=global SSIM", (16, 51), cv2.FONT_HERSHEY_SIMPLEX, .38, (190, 230, 255), 1, cv2.LINE_AA)
result = {"algorithm": "fixed-grid 72px anchor -> alpha template crop -> zero-mean cosine/ZNCC + SSIM + gradient cosine + HSV cosine", "input": str(data["input"]), "templateCount": len(templates), "gridNodeCount": len(records), "elapsedMs": round(elapsed, 2), "nodes": records}
(OUT / "3j8-small-roi-similarity-results.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
cv2.imwrite(str(OUT / "3j8-small-roi-similarity.png"), frame)
print(json.dumps({"overlay": str(OUT / "3j8-small-roi-similarity.png"), "summary": str(OUT / "3j8-small-roi-similarity-results.json"), "templateCount": len(templates), "gridNodeCount": len(records), "elapsedMs": round(elapsed, 2)}, ensure_ascii=False, indent=2))
