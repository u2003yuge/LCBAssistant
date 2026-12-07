"""Render the 3j_8 recognition evidence exported by visualize-recognition-3j8.mjs."""
from __future__ import annotations
import json, sys
from pathlib import Path
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
DATA = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT.parent / "outputs" / "3j8-recognition.json"
OUT = Path(sys.argv[2]) if len(sys.argv) > 2 else ROOT.parent / "outputs"
OUT.mkdir(parents=True, exist_ok=True)
data = json.loads(DATA.read_text(encoding="utf-8"))
image_path = Path(data["input"])
if not image_path.exists():
    image_path = ROOT.parent / "示例" / "3j_8.png"
raw_image = np.frombuffer(image_path.read_bytes(), dtype=np.uint8)
img = cv2.imdecode(raw_image, cv2.IMREAD_COLOR)
if img is None:
    raise SystemExit(f"cannot read {image_path}")
sx, sy = img.shape[1] / 1280.0, img.shape[0] / 720.0
font_path = r"C:\Windows\Fonts\simsun.ttc"
font = ImageFont.truetype(font_path, max(16, round(18 * sx))) if Path(font_path).exists() else ImageFont.load_default()
small_font = ImageFont.truetype(font_path, max(13, round(14 * sx))) if Path(font_path).exists() else ImageFont.load_default()

def xy(x, y): return int(round(x * sx)), int(round(y * sy))
def box(draw, roi, color, width=2):
    x, y = xy(roi.get("x", 0), roi.get("y", 0)); x2, y2 = xy(roi.get("x", 0) + roi.get("width", 0), roi.get("y", 0) + roi.get("height", 0))
    draw.rectangle((x, y, x2, y2), outline=color, width=width)
def label(draw, pos, text, fill=(255, 255, 255), bg=(25, 30, 38), f=small_font):
    x, y = pos; text = str(text)
    bb = draw.textbbox((x, y), text, font=f); draw.rectangle((bb[0]-3, bb[1]-2, bb[2]+3, bb[3]+2), fill=bg); draw.text((x, y), text, font=f, fill=fill)

# A: MAA/OCR result overlay. Every OCR region is shown, even when text is empty,
# so false negatives and detector boxes are visible during investigation.
base = Image.fromarray(cv2.cvtColor(img, cv2.COLOR_BGR2RGB)); draw = ImageDraw.Draw(base, "RGBA")
obs = data.get("observation", {}); nodes = obs.get("nodes", [])
colors = {"title": (255, 190, 60, 230), "action": (90, 220, 255, 230), "node": (120, 255, 120, 220)}
for node in nodes:
    p = node.get("point", {}); roi = node.get("roi", {})
    if roi: box(draw, roi, colors["node"], 2)
    label(draw, xy(p.get("x", 0) - 32, p.get("y", 0) - 55), f"{node.get('row','?')},{node.get('column','?')} {node.get('displayName','unknown')}", f=small_font)
for rec in data.get("maaOcr", {}).get("results", []):
    roi = rec.get("roi") or {}
    color = colors["action"] if rec.get("id") == "action-points" else colors["title"] if rec.get("id") == "floor-title" else colors["node"]
    box(draw, roi, color, 3)
    text = rec.get("text") or rec.get("rawText") or "<empty>"
    label(draw, xy(roi.get("x", 0), max(0, roi.get("y", 0) - 22)), f"OCR {rec.get('id')}: {text} ({float(rec.get('confidence',0)):.2f})", color[:3], f=small_font)
    for b in rec.get("boxes", []):
        local = {"x": roi.get("x", 0) + b.get("x", 0), "y": roi.get("y", 0) + b.get("y", 0), "width": b.get("width", 0), "height": b.get("height", 0)}
        box(draw, local, (255, 80, 190, 220), 1)
title = f"MAA/OCR evidence | floor={obs.get('floor',{}).get('value','unknown')} AP={obs.get('actionPoints',{}).get('value','unknown')} construction={obs.get('map',{}).get('constructionId','unknown')}"
label(draw, (18, 18), title, (255,255,255), (15,25,35), font)
base.save(OUT / "3j8-maa-ocr-overlay.png")

# B: True one-to-one ORB comparisons. Every PNG under node_color is compared
# independently with the 3j_8 map image. Each pair gets a side-by-side panel:
# left = map ROI keypoints, right = template keypoints, lines = RANSAC inliers.
def normalized_scene():
    crop = data.get("normalized", {}).get("crop", {})
    x, y = int(crop.get("x", 0)), int(crop.get("y", 0))
    w, h = int(crop.get("width", img.shape[1])), int(crop.get("height", img.shape[0]))
    source = img[max(0, y):min(img.shape[0], y+h), max(0, x):min(img.shape[1], x+w)]
    return cv2.resize(source, (1280, 720), interpolation=cv2.INTER_AREA)

scene = normalized_scene(); map_roi = scene[95:95+504, 79:79+1022]
scene_gray = cv2.cvtColor(map_roi, cv2.COLOR_BGR2GRAY)
orb = cv2.ORB_create(nfeatures=1800, fastThreshold=5, edgeThreshold=12)
scene_kp, scene_des = orb.detectAndCompute(scene_gray, None)
template_dir = ROOT / "assets" / "nodes" / "node_color"
pair_dir = OUT / "orb-node-color"; pair_dir.mkdir(parents=True, exist_ok=True)
records = []

def load_rgba(path):
    raw = np.frombuffer(path.read_bytes(), dtype=np.uint8)
    return cv2.imdecode(raw, cv2.IMREAD_UNCHANGED)

for path in sorted(template_dir.glob("*.png")):
    rgba = load_rgba(path)
    if rgba is None: continue
    if rgba.ndim == 3 and rgba.shape[2] == 4:
        alpha = rgba[:, :, 3]
        ys, xs = np.where(alpha > 8)
        if len(xs):
            x0, x1, y0, y1 = int(xs.min()), int(xs.max()) + 1, int(ys.min()), int(ys.max()) + 1
            template = rgba[y0:y1, x0:x1, :3]
            mask = alpha[y0:y1, x0:x1]
        else:
            template, mask = rgba[:, :, :3], None
    else:
        template, mask = rgba, None
    template_gray = cv2.cvtColor(template, cv2.COLOR_BGR2GRAY) if template.ndim == 3 else template
    template_kp, template_des = orb.detectAndCompute(template_gray, mask)
    good, inliers = [], []
    homography = None
    if template_des is not None and scene_des is not None and len(template_kp) >= 4:
        matcher = cv2.BFMatcher(cv2.NORM_HAMMING)
        pairs = matcher.knnMatch(template_des, scene_des, k=2)
        good = [a for a, b in pairs if a.distance < 0.78 * b.distance]
        if len(good) >= 4:
            src = np.float32([template_kp[m.queryIdx].pt for m in good]).reshape(-1, 1, 2)
            dst = np.float32([scene_kp[m.trainIdx].pt for m in good]).reshape(-1, 1, 2)
            homography, inlier_mask = cv2.findHomography(src, dst, cv2.RANSAC, 4.0)
            if inlier_mask is not None:
                inliers = [m for m, flag in zip(good, inlier_mask.ravel().tolist()) if flag]
    score = len(inliers) / max(1, len(good))
    # Keep the map panel at native normalized resolution and fit each template
    # into a bounded right panel while preserving aspect ratio.
    panel_h = max(map_roi.shape[0], 300) + 58
    right_w = 300
    canvas = np.zeros((panel_h, map_roi.shape[1] + right_w, 3), dtype=np.uint8)
    canvas[58:58+map_roi.shape[0], :map_roi.shape[1]] = map_roi
    scale = min((right_w - 20) / max(1, template.shape[1]), (panel_h - 78) / max(1, template.shape[0]))
    tw, th = max(1, round(template.shape[1] * scale)), max(1, round(template.shape[0] * scale))
    template_view = cv2.resize(template, (tw, th), interpolation=cv2.INTER_AREA)
    ox, oy = map_roi.shape[1] + (right_w - tw) // 2, 58 + (panel_h - 58 - th) // 2
    canvas[oy:oy+th, ox:ox+tw] = template_view
    # Draw only RANSAC inliers, which are the requested similar-feature lines.
    for match in inliers[:80]:
        sx0, sy0 = scene_kp[match.trainIdx].pt
        tx0, ty0 = template_kp[match.queryIdx].pt
        a = (round(sx0), round(sy0 + 58)); b = (round(ox + tx0 * scale), round(oy + ty0 * scale))
        cv2.line(canvas, a, b, (70, 235, 90), 1, cv2.LINE_AA)
        cv2.circle(canvas, a, 3, (50, 255, 80), -1, cv2.LINE_AA)
        cv2.circle(canvas, b, 3, (50, 255, 80), -1, cv2.LINE_AA)
    cv2.putText(canvas, f"3j_8 <-> {path.name} | keypoints scene={len(scene_kp)} template={len(template_kp) if template_kp else 0} good={len(good)} inliers={len(inliers)} score={score:.2f}", (12, 28), cv2.FONT_HERSHEY_SIMPLEX, .52, (255,255,255), 1, cv2.LINE_AA)
    cv2.putText(canvas, "left: normalized map ROI", (12, 48), cv2.FONT_HERSHEY_SIMPLEX, .42, (180,220,255), 1, cv2.LINE_AA)
    cv2.putText(canvas, "right: node_color template", (map_roi.shape[1] + 12, 48), cv2.FONT_HERSHEY_SIMPLEX, .42, (180,255,180), 1, cv2.LINE_AA)
    output_name = path.stem.replace("$", "_") + "-orb-pair.png"
    cv2.imwrite(str(pair_dir / output_name), canvas)
    records.append({"template": path.name, "output": str(pair_dir / output_name), "templateKeypoints": len(template_kp) if template_kp else 0, "goodMatches": len(good), "inliers": len(inliers), "score": round(float(score), 4)})

# Contact sheet for quick investigation: each tile is a template thumbnail with
# its measured ORB counts, while the per-template files retain every line.
thumb_w, thumb_h = 300, 178
cols = 4; rows = max(1, int(np.ceil(len(records) / cols)))
sheet = np.zeros((rows * thumb_h, cols * thumb_w, 3), dtype=np.uint8)
sheet[:] = (24, 28, 34)
for i, record in enumerate(records):
    r, c = divmod(i, cols); x0, y0 = c * thumb_w, r * thumb_h
    rgba = load_rgba(template_dir / record["template"]); rgb = rgba[:, :, :3] if rgba is not None and rgba.ndim == 3 else rgba
    if rgb is not None:
        thumb = cv2.resize(rgb, (110, 110), interpolation=cv2.INTER_AREA)
        sheet[y0+8:y0+118, x0+8:x0+118] = thumb
    cv2.putText(sheet, record["template"][:31], (x0+126, y0+30), cv2.FONT_HERSHEY_SIMPLEX, .42, (255,255,255), 1, cv2.LINE_AA)
    cv2.putText(sheet, f"kp {record['templateKeypoints']}  good {record['goodMatches']}", (x0+126, y0+60), cv2.FONT_HERSHEY_SIMPLEX, .42, (190,220,255), 1, cv2.LINE_AA)
    cv2.putText(sheet, f"inliers {record['inliers']}  score {record['score']:.2f}", (x0+126, y0+88), cv2.FONT_HERSHEY_SIMPLEX, .42, (120,255,150), 1, cv2.LINE_AA)
cv2.imwrite(str(OUT / "3j8-orb-node-graph.png"), sheet)
Path(OUT / "3j8-orb-node-color-results.json").write_text(json.dumps({"algorithm": "ORB + BFMatcher(Hamming) + Lowe ratio 0.78 + RANSAC findHomography", "sceneKeypoints": len(scene_kp), "templates": records}, ensure_ascii=False, indent=2), encoding="utf-8")
print(json.dumps({"maaOverlay": str(OUT / "3j8-maa-ocr-overlay.png"), "orbGraph": str(OUT / "3j8-orb-node-graph.png"), "orbPairs": str(pair_dir), "orbSummary": str(OUT / "3j8-orb-node-color-results.json")}, ensure_ascii=False, indent=2))
