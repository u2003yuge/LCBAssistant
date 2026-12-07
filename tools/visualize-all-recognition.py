"""Run the native recognition pipeline over every example image.

Outputs are investigation artefacts only: originals are never renamed or
overwritten.  Each image receives a normalized PNG overlay and a Markdown
summary containing the algorithm evidence and timing measured for that frame.
"""
from __future__ import annotations

import base64
import json
import sys
import time
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
DATASET = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT.parent / "示例"
OUT = Path(sys.argv[2]) if len(sys.argv) > 2 else ROOT.parent / "outputs"
REPORTS = OUT / "recognition-reports"
VIS = OUT / "recognition-visualizations"
RENAMED = OUT / "recognized-images"
REPORTS.mkdir(parents=True, exist_ok=True)
VIS.mkdir(parents=True, exist_ok=True)
RENAMED.mkdir(parents=True, exist_ok=True)

sys.path.insert(0, str(ROOT))
from recognition.native import paddleocr_recognizer as native  # noqa: E402

catalog = json.loads((ROOT / "config" / "map-constructions.json").read_text(encoding="utf-8"))
node_config = json.loads((ROOT / "config" / "node-recognition.json").read_text(encoding="utf-8"))
lexicon = sorted({item["displayName"] for item in node_config.get("templates", [])})

font_path = Path(r"C:\Windows\Fonts\simsun.ttc")
font = ImageFont.truetype(str(font_path), 18) if font_path.exists() else ImageFont.load_default()
small_font = ImageFont.truetype(str(font_path), 14) if font_path.exists() else ImageFont.load_default()


def draw_label(draw: ImageDraw.ImageDraw, x: int, y: int, text: str, color=(255, 255, 255)):
    text = str(text)
    bb = draw.textbbox((x, y), text, font=small_font)
    draw.rectangle((bb[0] - 3, bb[1] - 2, bb[2] + 3, bb[3] + 2), fill=(18, 23, 30, 215))
    draw.text((x, y), text, font=small_font, fill=color)


def process_image(path: Path):
    started = time.perf_counter()
    request = {
        "imageDataUrl": base64.b64encode(path.read_bytes()).decode("ascii"),
        "normalizeFrame": True,
        "recognizeConstruction": True,
        "autoNodeSemantics": True,
        "constructionCatalog": catalog["constructions"],
        "nodeLexicon": lexicon,
        "batchMaxWidth": 96,
        "regions": [{"id": "actionPoints", "withoutDet": True, "digitOnly": True,
                     "roi": {"x": 1152, "y": 114, "width": 58, "height": 82}}],
    }
    result = native.process(request)
    result["visualizationWallClockMs"] = round((time.perf_counter() - started) * 1000, 2)
    return result


def render(path: Path, result: dict, out_path: Path):
    # The sidecar always returns normalized 1280x720 coordinates.
    raw = cv2.imdecode(np.frombuffer(path.read_bytes(), np.uint8), cv2.IMREAD_COLOR)
    if raw is None:
        raise RuntimeError(f"cannot decode {path}")
    normalized, _ = native.normalize_input_frame(raw)
    image = Image.fromarray(cv2.cvtColor(normalized, cv2.COLOR_BGR2RGB)).convert("RGBA")
    draw = ImageDraw.Draw(image, "RGBA")
    nodes = [item for item in result.get("results", []) if str(item.get("id", "")).startswith("node:")]
    for item in nodes:
        roi = item.get("roi") or {}
        x, y = int(roi.get("x", 0)), int(roi.get("y", 0))
        w, h = int(roi.get("width", 0)), int(roi.get("height", 0))
        # Include the icon above its text ROI so the complete fixed-grid cell
        # is visible during investigation.
        cell = (x - 8, max(0, y - 58), x + w + 8, y + h + 5)
        accepted = bool(item.get("semantic", {}).get("accepted", True))
        color = (50, 230, 100, 220) if accepted else (255, 175, 40, 230)
        draw.rectangle(cell, outline=color, width=2)
        text = item.get("text") or item.get("semantic", {}).get("prediction") or "unknown"
        label_width = draw.textlength(text, font=small_font)
        draw_label(draw, int(x + (w - label_width) / 2), max(0, y - 22), text, color[:3])

    # Mark the independently detected 实托邦 core with a red frame and cross.
    core = result.get("areaEffect")
    if core and core.get("nodeId"):
        target = next((item for item in nodes if item.get("id") == core["nodeId"]), None)
        if target:
            roi = target.get("roi") or {}
            x, y = int(roi.get("x", 0)), int(roi.get("y", 0))
            cx, cy = x + int(roi.get("width", 0)) // 2, max(0, y - 31)
            draw.ellipse((cx - 40, cy - 40, cx + 40, cy + 40), outline=(255, 50, 50, 245), width=4)
            draw.line((cx - 28, cy - 28, cx + 28, cy + 28), fill=(255, 50, 50, 245), width=3)
            draw.line((cx + 28, cy - 28, cx - 28, cy + 28), fill=(255, 50, 50, 245), width=3)
            draw_label(draw, cx - 38, cy - 57, "实托邦核心", (255, 90, 90))

    floor = result.get("constructionRanking", {}).get("candidates", [{}])[0].get("floor")
    construction = result.get("autoConstructionId") or "unknown"
    action = next((item.get("text") for item in result.get("results", []) if item.get("id") == "actionPoints"), None)
    title = f"BlackFlow recognition | construction={construction} floor={floor or 'unknown'} AP={action or 'unknown'} | {result.get('elapsedMs', 0):.1f} ms"
    draw.rectangle((10, 10, 950, 40), fill=(12, 20, 28, 220))
    draw.text((18, 14), title, font=font, fill=(255, 255, 255, 255))
    image.convert("RGB").save(out_path)


def write_report(path: Path, result: dict, report_path: Path, visual_name: str):
    construction = result.get("autoConstructionId") or "unknown"
    ranking = result.get("constructionRanking", {}).get("candidates", [])
    action = next((item.get("text") for item in result.get("results", []) if item.get("id") == "actionPoints"), None)
    nodes = [item for item in result.get("results", []) if str(item.get("id", "")).startswith("node:")]
    lines = [f"# 识别结果：{path.name}", "", "## 总览", "",
             f"- 推断构造：`{construction}`",
             f"- 楼层：`{(ranking[0].get('floor') if ranking else None) or 'unknown'}`",
             f"- 行动力：`{action or 'unknown'}`",
             f"- 实托邦核心：`{(result.get('areaEffect') or {}).get('nodeId', '未检测到')}`",
             f"- 算法耗时：`{result.get('elapsedMs', 0)} ms`（可视化墙钟 {result.get('visualizationWallClockMs', 0)} ms）",
             f"- 可视化：`../recognition-visualizations/{visual_name}`", "",
             "## 构造候选", "", "|排名|构造|分数|margin|ambiguous|", "|---:|---|---:|---:|---|"]
    for index, item in enumerate(ranking[:3], 1):
        lines.append(f"|{index}|{item.get('id')}|{float(item.get('score', 0)):.4f}|{float(item.get('margin', 0)):.4f}|{item.get('ambiguous', False)}|")
    lines.extend(["", "## 固定网格节点", "", "|网格|识别内容|置信度|决策|", "|---|---|---:|---|"])
    for item in nodes:
        sem = item.get("semantic") or {}
        text = item.get("text") or sem.get("prediction") or "unknown"
        lines.append(f"|{item.get('id')}|{text}|{float(item.get('confidence', 0)):.3f}|{item.get('decision', '')}|")
    lines.extend(["", "## 逐行节点稿（算法预测，待人工核对）", ""])
    rows = {}
    for item in nodes:
        row, col = item["id"].removeprefix("node:r").split("c")
        text = item.get("text") or (item.get("semantic") or {}).get("prediction") or "unknown"
        if item["id"] == (result.get("areaEffect") or {}).get("nodeId"):
            text = f"~~{text}~~"
        rows.setdefault(int(row), []).append((int(col), text))
    for row in sorted(rows):
        lines.append("- " + "、".join(text for _, text in sorted(rows[row])))
    if result.get("areaEffect"):
        lines.extend(["", "## 实托邦核心证据", "", f"`{json.dumps(result['areaEffect'], ensure_ascii=False)}`"])
    lines.extend(["", "## 诊断", "", f"```json\n{json.dumps({'algorithm': result.get('algorithm'), 'timings': result.get('timings'), 'provider': result.get('provider')}, ensure_ascii=False, indent=2)}\n```"])
    report_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main():
    images = sorted([*DATASET.glob("*.png"), *DATASET.glob("*.jpg"), *DATASET.glob("*.jpeg")])
    summary = []
    for path in images:
        try:
            result = process_image(path)
            stem = path.stem
            construction = result.get("autoConstructionId") or "unknown"
            visual_name = f"{stem}--{construction}-recognized.png"
            report_name = f"{stem}--{construction}-recognized.md"
            render(path, result, VIS / visual_name)
            write_report(path, result, REPORTS / report_name, visual_name)
            # A safe, non-destructive renamed copy makes the inferred map
            # construction easy to sort while preserving the source image.
            renamed = RENAMED / f"{construction}__{path.name}"
            renamed.write_bytes(path.read_bytes())
            summary.append({"image": path.name, "construction": construction, "nodes": len([x for x in result.get('results', []) if str(x.get('id','')).startswith('node:')]), "core": (result.get("areaEffect") or {}).get("nodeId"), "elapsedMs": result.get("elapsedMs"), "report": str(REPORTS / report_name), "visual": str(VIS / visual_name)})
            print(json.dumps(summary[-1], ensure_ascii=False), flush=True)
        except Exception as exc:
            summary.append({"image": path.name, "error": str(exc)})
            print(json.dumps(summary[-1], ensure_ascii=False), flush=True)
    (OUT / "recognition-batch-summary.json").write_text(json.dumps({"algorithm": "fixed-grid Canny + MAA PaddleOCR DB/CTC + independent realtopia-core red-halo evidence", "images": summary}, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"images": len(images), "outputs": str(OUT), "summary": str(OUT / 'recognition-batch-summary.json')}, ensure_ascii=False))


if __name__ == "__main__":
    main()
