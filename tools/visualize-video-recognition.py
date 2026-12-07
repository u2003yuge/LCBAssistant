"""Visualize real recognition evidence on selected long-video frames."""
from __future__ import annotations

import argparse
import base64
import html
import importlib.util
import json
import sys
from pathlib import Path

import cv2
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native import paddleocr_recognizer as native  # noqa: E402

FONT_PATH = Path(r"C:\Windows\Fonts\msyh.ttc")
FONT = ImageFont.truetype(str(FONT_PATH), 18) if FONT_PATH.exists() else ImageFont.load_default()
SMALL = ImageFont.truetype(str(FONT_PATH), 14) if FONT_PATH.exists() else ImageFont.load_default()
TINY = ImageFont.truetype(str(FONT_PATH), 12) if FONT_PATH.exists() else ImageFont.load_default()
DEFAULT_REPORT = ROOT.parent / "视频" / "切片" / "validated" / "validated-summary.json"


def load_probe_module():
    path = ROOT / "tools" / "stream-video-probe.py"
    spec = importlib.util.spec_from_file_location("lcb_stream_video_probe", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def pil(image):
    return Image.fromarray(cv2.cvtColor(image, cv2.COLOR_BGR2RGB)).convert("RGBA")


def text_box(draw, xy, text, fill=(245, 248, 252, 255), font=SMALL, anchor="la"):
    bounds = draw.textbbox(xy, text, font=font, anchor=anchor)
    draw.rectangle((bounds[0] - 4, bounds[1] - 2, bounds[2] + 4, bounds[3] + 2),
                   fill=(8, 12, 17, 220))
    draw.text(xy, text, fill=fill, font=font, anchor=anchor)


def player_templates():
    config = json.loads((ROOT / "config" / "assets.json").read_text(encoding="utf-8"))
    output = []
    for key, asset in config.get("recognition", {}).get("player", {}).items():
        if not asset.get("path"):
            continue
        output.append({"id": f"player-{key}",
                       "assetKey": f"player{key[0].upper()}{key[1:]}",
                       "path": f"assets/{asset['path']}"})
    return output


def recognize(image, catalog, lexicon, players):
    ok, encoded = cv2.imencode(".png", image)
    if not ok:
        raise RuntimeError("cannot encode frame")
    return native.process({
        "imageDataUrl": base64.b64encode(encoded).decode("ascii"),
        "normalizeFrame": False,
        "recognizeConstruction": True,
        "autoNodeSemantics": True,
        "recognizeBosses": True,
        "recognizeNodeMarkers": True,
        "recognizeCore": True,
        "diagnosticNodeBoxes": True,
        "autoPlayerGrid": True,
        "playerTemplates": players,
        "playerRegion": {"x": 79, "y": 95, "width": 1022, "height": 504},
        "playerThreshold": .48,
        "nodeIconMode": "fuse",
        "nodeIconSchedule": "primary",
        "constructionCatalog": catalog,
        "nodeLexicon": lexicon,
        "batchMaxWidth": 96,
        "regions": [{"id": "actionPoints", "withoutDet": True, "digitOnly": True,
                     "roi": {"x": 1152, "y": 114, "width": 58, "height": 82}}],
    })


def overlay_source(source, crop, timestamp, output):
    canvas = pil(source)
    draw = ImageDraw.Draw(canvas, "RGBA")
    height, width = source.shape[:2]
    left, top, right, bottom = crop
    box = (round(width * left), round(height * top), round(width * right), round(height * bottom))
    draw.rectangle(box, outline=(70, 230, 255, 255), width=4)
    text_box(draw, (box[0] + 8, box[1] + 8),
             f"游戏内容 ROI（按比例）  t={timestamp:.1f}s", (70, 230, 255, 255), FONT)
    canvas.convert("RGB").save(output, quality=94)


def overlay_recognition(image, result, gate, timestamp, output):
    canvas = pil(image)
    draw = ImageDraw.Draw(canvas, "RGBA")
    ranking = result.get("constructionRanking") or {}
    best = (ranking.get("candidates") or [{}])[0]
    construction = best.get("id") or "unknown"

    # Draw the fitted topology using the catalog edge geometry returned by the
    # recognizer. The line is an inferred construction edge, not a truth label.
    seed = best.get("gridSeed")
    if seed:
        ox, oy, sx, sy = seed
        candidate = next((item for item in CATALOG if item.get("id") == construction), None)
        points = {item["id"]: (round(ox + (item["column"] - 1) * sx),
                               round(oy + (item["row"] - 1) * sy))
                  for item in (candidate or {}).get("nodes", [])}
        for left, right in (candidate or {}).get("edges", []):
            if left in points and right in points:
                draw.line((*points[left], *points[right]), fill=(80, 190, 255, 145), width=2)

    regions = result.get("nodeRegions") or {}
    for item in result.get("results", []):
        ident = str(item.get("id", ""))
        if not ident.startswith("node:"):
            continue
        region = regions.get(ident) or {}
        observed = region.get("observedBox")
        search = region.get("searchBox")
        if observed:
            x, y, width, height = observed
            draw.rectangle((x, y, x + width, y + height), outline=(65, 210, 255, 255), width=2)
        elif search:
            x, y, width, height = search
            draw.rectangle((x, y, x + width, y + height), outline=(135, 150, 165, 150), width=1)

        roi = item.get("roi") or {}
        x, y = int(roi.get("x", 0)), int(roi.get("y", 0))
        bounds = (item.get("textEvidence") or {}).get("tightBounds")
        accepted = bool((item.get("semantic") or {}).get("accepted"))
        colour = (70, 240, 140, 255) if accepted else (255, 185, 65, 255)
        if bounds:
            x0, y0, x1, y1 = map(int, bounds)
            draw.rectangle((x + x0, y + y0, x + x1, y + y1), outline=colour, width=2)
        center = region.get("center")
        if center:
            cx, cy = map(int, center)
            name = str(item.get("text") or "unknown")
            confidence = float(item.get("confidence", 0) or 0)
            text_box(draw, (cx, cy + 35), f"{name} {confidence:.2f}", colour, TINY, "ma")

    scan = result.get("playerScan") or {}
    for match in (scan.get("matches") or [])[:1]:
        if not match:
            continue
        x, y = int(match.get("x", 0)), int(match.get("y", 0))
        width, height = int(match.get("width", 0)), int(match.get("height", 0))
        draw.rectangle((x, y, x + width, y + height), outline=(255, 220, 65, 255), width=4)
        text_box(draw, (x, max(24, y - 6)), "玩家位置", (255, 220, 65, 255), SMALL, "lb")

    map_presence = result.get("mapPresence") or {}
    action = next((item.get("text") for item in result.get("results", [])
                   if item.get("id") == "actionPoints"), "")
    header = (f"t={timestamp:.1f}s  构造={construction}  score={float(best.get('score', 0)):.3f}  "
              f"节点证据={map_presence.get('confidentNodeCount', 0)}  行动力={action or '?'}  "
              f"地图门控={'通过' if map_presence.get('accepted') else '拒绝'}  总耗时={result.get('elapsedMs', 0):.1f}ms")
    text_box(draw, (12, 12), header, (255, 255, 255, 255), FONT)
    text_box(draw, (12, 42),
             "蓝框=实际 Canny 节点轮廓；绿/橙框=OCR 文字范围；浅蓝线=拟合构造道路；黄框=玩家模板",
             (210, 225, 238, 255), SMALL)
    canvas.convert("RGB").save(output, quality=95)


def select_samples(report, count):
    samples = [item for item in report.get("samples", []) if item.get("accepted")]
    if not samples:
        return []
    chosen = []
    for index in range(count):
        target = round((index + .5) * (len(samples) - 1) / count)
        window = samples[max(0, target - 5):min(len(samples), target + 6)]
        chosen.append(max(window, key=lambda item: int((item.get("recognition") or {}).get("confidentNodeCount", 0))))
    unique = {float(item["timestamp"]): item for item in chosen}
    return [unique[key] for key in sorted(unique)]


def render_index(records, output):
    cards = []
    for item in records:
        cards.append(f"""<article><h2>{html.escape(item['video'])} · {item['timestamp']:.1f}s</h2>
        <p>{html.escape(item['summary'])}</p>
        <img src="{html.escape(item['source'])}" alt="原始直播区域" loading="lazy">
        <img src="{html.escape(item['overlay'])}" alt="识别标注" loading="lazy"></article>""")
    output.write_text("""<!doctype html><meta charset="utf-8"><title>视频识别可视化</title>
    <style>body{margin:0;background:#10151a;color:#e8eef3;font:14px 'Microsoft YaHei',sans-serif}
    main{max-width:1320px;margin:auto;padding:24px}article{margin:0 0 32px;border-top:1px solid #41505d;padding-top:14px}
    h1{font-size:24px}h2{font-size:18px}p{color:#aebdca}img{display:block;width:100%;height:auto;margin:10px 0;background:#050708}</style>
    <main><h1>黑流树海视频识别可视化</h1><p>每组先显示原始直播布局的裁剪框，再显示当前正式识别链路的像素证据和预测。</p>"""
                      + "".join(cards) + "</main>", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--summary", type=Path, default=DEFAULT_REPORT)
    parser.add_argument("--output", type=Path,
                        default=ROOT.parent / "视频" / "切片" / "visualizations")
    parser.add_argument("--per-video", type=int, default=3)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    summary = json.loads(args.summary.read_text(encoding="utf-8"))
    probe = load_probe_module()
    global CATALOG
    CATALOG, lexicon = probe.load_native_request_assets()
    players = player_templates()
    records = []
    for video_number, video_entry in enumerate(summary.get("videos", []), 1):
        report = json.loads(Path(video_entry["report"]).read_text(encoding="utf-8"))
        source_path = Path(report["video"])
        crop = tuple(report.get("contentCrop") or (.008, .014, .875, .889))
        capture = cv2.VideoCapture(str(source_path))
        for sample_number, sample in enumerate(select_samples(report, args.per_video), 1):
            timestamp = float(sample["timestamp"])
            capture.set(cv2.CAP_PROP_POS_MSEC, timestamp * 1000)
            ok, source = capture.read()
            if not ok:
                continue
            normalized = probe.normalize_game_content(source, crop)
            gate = probe.cheap_map_features(normalized)
            result = recognize(normalized, CATALOG, lexicon, players)
            stem = f"v{video_number}-{sample_number}-{round(timestamp):05d}s"
            source_name, overlay_name = f"{stem}-source-roi.jpg", f"{stem}-recognition.jpg"
            overlay_source(source, crop, timestamp, args.output / source_name)
            overlay_recognition(normalized, result, gate, timestamp, args.output / overlay_name)
            presence = result.get("mapPresence") or {}
            records.append({"video": source_path.name, "timestamp": timestamp,
                            "source": source_name, "overlay": overlay_name,
                            "summary": (f"构造 {result.get('autoConstructionId')}；可信节点 {presence.get('confidentNodeCount', 0)}；"
                                        f"门控 {'通过' if presence.get('accepted') else '拒绝'}；{result.get('elapsedMs', 0):.1f} ms")})
        capture.release()
    render_index(records, args.output / "index.html")
    (args.output / "evidence.json").write_text(json.dumps(records, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"output": str(args.output), "samples": len(records),
                      "index": str(args.output / 'index.html')}, ensure_ascii=False, indent=2))


CATALOG = []
if __name__ == "__main__":
    main()
