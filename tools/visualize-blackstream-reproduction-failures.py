"""Render per-frame diagnostics for the weakest reproduction-dataset cases.

The recognizer receives only image pixels and the shipped project catalog. The
dataset annotation is consulted after inference only to calculate the report;
images contain predictions and actual Canny crop bounds only. In particular,
record identifiers, image names and annotation text never enter inference.
"""
from __future__ import annotations

import argparse
import base64
import json
import html
import sys
import time
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native import canny_construction_recognizer as canny  # noqa: E402
from recognition.native import paddleocr_recognizer as native  # noqa: E402

BUNDLE_DEFAULT = ROOT.parent / "blackstream-map-reproduction-20260906" / "blackstream-map-reproduction-20260906"
OUTPUT_DEFAULT = ROOT.parent / "outputs" / "task112-recognition"
FONT_PATH = Path(r"C:\Windows\Fonts\msyh.ttc")
FONT = ImageFont.truetype(str(FONT_PATH), 16) if FONT_PATH.exists() else ImageFont.load_default()
SMALL = ImageFont.truetype(str(FONT_PATH), 13) if FONT_PATH.exists() else ImageFont.load_default()
EMPTY_ALIASES = {"空节点", "林间空地"}


def load_jsonl(path: Path):
    records = {}
    with path.open(encoding="utf-8") as handle:
        for line in handle:
            if line.strip():
                item = json.loads(line)
                records[item.get("record_id") or item.get("record_uid") or item["id"]] = item
    return records


def node_key(item):
    value = str(item.get("id", ""))
    if not value.startswith("node:r"):
        return None
    try:
        row, column = value.removeprefix("node:r").split("c", 1)
        return int(row) - 1, int(column) - 1
    except ValueError:
        return None


def label(value):
    value = str(value or "unknown")
    return "林间空地" if value in EMPTY_ALIASES else value


def draw_text(draw, xy, text, fill, anchor="la"):
    box = draw.textbbox(xy, text, font=SMALL, anchor=anchor)
    draw.rectangle((box[0] - 2, box[1] - 1, box[2] + 2, box[3] + 1), fill=(14, 18, 24, 210))
    draw.text(xy, text, font=SMALL, fill=fill, anchor=anchor)


def to_pil(image):
    return Image.fromarray(cv2.cvtColor(image, cv2.COLOR_BGR2RGB)).convert("RGBA")


def save_roi(image, path, roi):
    x, y, width, height = roi
    cv2.imwrite(str(path), image[y:y + height, x:x + width])


def cny_image(image, bounds):
    x, y, width, height = bounds
    roi = image[y:y + height, x:x + width]
    gray = canny.geometry_gray(roi)
    illumination = float(np.clip(np.percentile(gray, 90) / 95.0, .65, 1.20))
    return cv2.Canny(cv2.GaussianBlur(gray, (3, 3), 0), round(45 * illumination), round(125 * illumination))


def overlay_recognition(image, result, path, show_search=False):
    """Draw returned Canny bounds, never catalog/truth proxy rectangles."""
    canvas = to_pil(image)
    draw = ImageDraw.Draw(canvas, 'RGBA')
    ranking = result.get('constructionRanking') or {}
    for item in result.get('results', []):
        if node_key(item) is None:
            continue
        roi = item['roi']
        x, y, w, h = (roi[k] for k in ('x', 'y', 'width', 'height'))
        evidence = item.get('textEvidence') or {}
        bounds = evidence.get('tightBounds')
        color = (80, 245, 130) if item.get('semantic', {}).get('accepted') else (255, 190, 70)
        node_region = (result.get('nodeRegions') or {}).get(item['id'], {})
        observed = node_region.get('observedBox')
        if observed:
            nx, ny, nw, nh = observed
            draw.rectangle((nx, ny, nx+nw-1, ny+nh-1), outline=(80, 190, 255), width=2)
        elif node_region.get('searchBox'):
            nx, ny, nw, nh = node_region['searchBox']
            for px in range(nx, nx+nw, 10):
                draw.line((px, ny, min(px+5,nx+nw-1), ny), fill=(150,160,175), width=1)
                draw.line((px, ny+nh-1, min(px+5,nx+nw-1), ny+nh-1), fill=(150,160,175), width=1)
            for py in range(ny, ny+nh, 10):
                draw.line((nx, py, nx, min(py+5,ny+nh-1)), fill=(150,160,175), width=1)
                draw.line((nx+nw-1, py, nx+nw-1, min(py+5,ny+nh-1)), fill=(150,160,175), width=1)
        if show_search:
            draw.rectangle((x, y, x+w-1, y+h-1), outline=(170, 180, 200), width=1)
        if bounds:
            x0, y0, x1, y1 = bounds
            draw.rectangle((x+x0, y+y0, x+x1-1, y+y1-1), outline=color, width=2)
        icon = item.get('iconEvidence') or {}
        if not node_region and icon.get('candidates'):
            candidate = icon['candidates'][0]
            ix,iy,iw,ih = candidate['box']
            draw.rectangle((ix,iy,ix+iw,iy+ih),outline=(80,200,255),width=2)
        text = item.get('text') or 'unknown'
        caption_y = y+(bounds[3] if bounds else min(h,18))+2
        if item.get('boss', {}).get('status') == 'confirmed':
            text += ' '+item['boss']['bossId']
        draw_text(draw, (x+w/2, caption_y), text, color, 'ma')
    core = result.get('coreDetection') or {}
    if core.get('nodeId') and core.get('candidates'):
        box = core['candidates'][0].get('box')
        if box:
            x,y,w,h = box
            draw.rectangle((x,y,x+w,y+h),outline=(255,80,100),width=2)
            draw_text(draw,(x,y-5),'实托邦核心候选',(255,80,100),'lb')
    if show_search:
        bounds = ranking.get('searchRoi', canny.MAP_ROI)
        x, y, w, h = bounds
        draw.rectangle((x, y, x+w-1, y+h-1), outline=(60, 180, 255), width=2)
    draw_text(draw, (10, 12), f"预测构造: {result.get('autoConstructionId')} | 蓝实框=节点轮廓; 灰虚框=未确认节点候选; 绿/橙框=文字范围", (255, 255, 255))
    canvas.convert('RGB').save(path)


def overlay_registration(image, result, path):
    canvas = to_pil(image)
    draw = ImageDraw.Draw(canvas, 'RGBA')
    ranking = result.get('constructionRanking') or {}
    for anchor in ranking.get('registration', {}).get('anchors', []):
        draw.rectangle(anchor['box'], outline=(255, 220, 60), width=2)
    best = (ranking.get('candidates') or [{}])[0]
    if best.get('mapRoi'):
        x, y, w, h = best['mapRoi']
        draw.rectangle((x, y, x+w-1, y+h-1), outline=(0, 210, 255), width=2)
    floor = ranking.get('floorEvidence') or {}
    if floor.get('box'):
        x, y, w, h = floor['box']
        draw.rectangle((x,y,x+w-1,y+h-1), outline=(255,130,245), width=2)
        draw_text(draw,(x,y+h+4),
                  f"{floor.get('raw', '')} {floor.get('confidence', 0):.3f} {floor.get('status')}",
                  (255,130,245))
    draw_text(draw, (10, 12), '黄框=空节点模板/Hough定位证据; 蓝框=估计地图范围', (255, 255, 255))
    canvas.convert('RGB').save(path)


def export_canny_crops(image, result, directory):
    directory.mkdir(parents=True, exist_ok=True)
    records = []
    for item in result.get('results', []):
        if node_key(item) is None:
            continue
        bounds = (item.get('textEvidence') or {}).get('tightBounds')
        if not bounds:
            continue
        crop = native.crop_region(image, item)
        x0, y0, x1, y1 = bounds
        crop = crop[y0:y1, x0:x1]
        if not crop.size:
            continue
        filename = str(item['id']).removeprefix('node:')+'.png'
        cv2.imwrite(str(directory/filename), crop)
        records.append({'image': filename, 'prediction': item.get('text'),
                        'rawText': item.get('rawText'), 'roi': item.get('roi'),
                        'tightBounds': bounds, 'decision': item.get('decision'),
                        'humanReviewed': False})
    (directory/'index.json').write_text(json.dumps(records, ensure_ascii=False, indent=2), encoding='utf8')


def selected_rows(evaluation, count):
    """Use completed scoring only to choose audit examples, never inference."""
    rows = [row for row in evaluation.get("records", []) if row.get("nodes")]
    def severity(row):
        nodes = row["nodes"]
        hit_rate = nodes.get("hits", 0) / max(1, nodes.get("expected", 0))
        return (0 if not row.get("constructionCorrect") else 1, hit_rate, -nodes.get("expected", 0), row["recordId"])
    return sorted(rows, key=severity)[:count]


def render_case(record, image_path, annotations, catalog, lexicon, output):
    source = native.decode_image(base64.b64encode(image_path.read_bytes()).decode("ascii"))
    normalized, _ = native.normalize_input_frame(source)
    encoded_ok, encoded_bytes = cv2.imencode(".png", normalized)
    if not encoded_ok:
        raise RuntimeError(f"failed to encode {record['recordId']}")
    started = time.perf_counter()
    # Pixel-only inference. No annotation/record metadata is passed here.
    result = native.process({"imageDataUrl": base64.b64encode(encoded_bytes.tobytes()).decode("ascii"),
                             "normalizeFrame": False, "recognizeConstruction": True,
                             "autoNodeSemantics": True, "constructionCatalog": catalog,
                             "nodeLexicon": lexicon, "batchMaxWidth": 96, "diagnosticNodeBoxes": True})
    wall_clock = round((time.perf_counter() - started) * 1000, 2)

    # The rest of this function is post-inference audit work.
    annotation = annotations[record["recordId"]]
    truth_id, predicted_id = record.get("truthConstruction"), result.get("autoConstructionId")
    truth_by_slot = {(int(node["slot"][1]), int(node["slot"][0])): node["type"].get("label_zh", "unknown")
                     for node in annotation.get("nodes", []) if len(node.get("slot", [])) == 2}
    prediction_by_slot = {key: item.get("text") or (item.get("semantic") or {}).get("prediction") or "unknown"
                          for item in result.get("results", []) if (key := node_key(item)) is not None}
    output.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(output / "source.png"), source)
    cv2.imwrite(str(output / "normalized.png"), normalized)
    search_roi = result.get('constructionRanking', {}).get('searchRoi', canny.MAP_ROI)
    save_roi(normalized, output / "map-roi.png", search_roi)
    cv2.imwrite(str(output / "canny-map-roi.png"), cny_image(normalized, search_roi))
    overlay_recognition(normalized, result, output / 'canny-recognition-overlay.png')
    overlay_recognition(normalized, result, output / 'ocr-search-rois.png', show_search=True)
    overlay_registration(normalized, result, output / 'registration-anchors.png')
    export_canny_crops(normalized, result, output / 'ocr-crops')
    matching = sum(label(prediction_by_slot.get(slot)) == label(value) for slot, value in truth_by_slot.items())
    payload = {"recordId": record["recordId"], "truthConstruction": truth_id,
               "predictedConstruction": predicted_id, "priorEvaluation": record,
               "freshInference": result, "nodeComparison": {"matchingLabels": matching,
               "truthNodes": len(truth_by_slot), "predictedNodes": len(prediction_by_slot),
               "predictionBySlot": {f"r{r + 1}c{c + 1}": label(v) for (r, c), v in prediction_by_slot.items()},
               "truthBySlot": {f"r{r + 1}c{c + 1}": label(v) for (r, c), v in truth_by_slot.items()}},
               "visualizationWallClockMs": wall_clock}
    (output / "result.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    rank = result.get("constructionRanking", {}).get("candidates", [])
    lines = [f"# {record['recordId']} 低准确率诊断", "", "## 结论", "",
             f"- 真值构造：`{truth_id}`；像素链路预测：`{predicted_id}`；Top-3 包含真值：`{any(x.get('id') == truth_id for x in rank)}`。",
             f"- 新鲜推理耗时：`{wall_clock} ms`（sidecar 内部 `{result.get('elapsedMs')} ms`）。",
             f"- 节点同标签：`{matching}/{len(truth_by_slot)}`；此数仅用于可视化核对，正式指标仍由评测器统一计算。",
             "- 推理已完成后才读取标注；标注和记录编号没有传给识别器。", "", "## 文件", "",
             "- `source.png`：原始截图。", "- `normalized.png`：识别器输入的 1280×720 归一化帧。",
             "- `map-roi.png` / `canny-map-roi.png`：构造 Canny 证据。",
             "- `canny-recognition-overlay.png`：仅实际 Canny 文字框与预测标签，没有真值框。",
             "- `ocr-search-rois.png`：同一结果，额外用灰框显示实际 OCR 搜索范围。",
             "- `registration-anchors.png`：空节点模板/Hough 定位证据，非 Canny 文字框。", "", "## 构造候选", "",
             "|排名|构造|score|nodeScore|roadScore|roadPresence|margin|ambiguous|", "|---:|---|---:|---:|---:|---:|---:|---|"]
    for number, item in enumerate(rank[:3], 1):
        lines.append(f"|{number}|{item.get('id')}|{item.get('score', 0):.4f}|{item.get('nodeScore', 0):.4f}|{item.get('roadScore', 0):.4f}|{item.get('roadPresence', 0):.4f}|{item.get('margin', 0):.4f}|{item.get('ambiguous')}|")
    (output / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return payload


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--bundle", type=Path, default=BUNDLE_DEFAULT)
    parser.add_argument("--evaluation", type=Path, default=ROOT / "outputs" / "blackstream-reproduction-reviewed-931-v2.json")
    parser.add_argument("--output", type=Path, default=OUTPUT_DEFAULT)
    parser.add_argument("--count", type=int, default=24)
    parser.add_argument('--record-id', action='append', default=[], help='Select a completed evaluation record for visualization only')
    args = parser.parse_args()
    evaluation = json.loads(args.evaluation.read_text(encoding="utf-8"))
    catalog = json.loads((ROOT / "config" / "map-constructions.json").read_text(encoding="utf-8"))["constructions"]
    node_config = json.loads((ROOT / "config" / "node-recognition.json").read_text(encoding="utf-8"))
    lexicon = sorted({item["displayName"] for item in node_config.get("templates", [])})
    manifest = {item["recordId"]: item for item in json.loads((args.bundle / "dataset-manifest.json").read_text(encoding="utf-8"))["records"]}
    annotations = load_jsonl(args.bundle / "annotations" / "reviewed" / "annotations.jsonl")
    cases = []
    chosen = ([row for row in evaluation['records'] if row['recordId'] in args.record_id]
              if args.record_id else selected_rows(evaluation, args.count))
    for record in chosen:
        record_id = record["recordId"]
        if record_id not in manifest or record_id not in annotations:
            continue
        case = render_case(record, args.bundle / manifest[record_id]["image"], annotations, catalog, lexicon, args.output / record_id)
        cases.append({"recordId": record_id, "folder": record_id, "truth": case["truthConstruction"], "prediction": case["predictedConstruction"], "matchingLabels": case["nodeComparison"]["matchingLabels"], "truthNodes": case["nodeComparison"]["truthNodes"]})
        print(json.dumps(cases[-1], ensure_ascii=False), flush=True)
    # Build a relative-link gallery over every generated case, including prior selections.
    folders = sorted(p.parent for p in args.output.glob('*/canny-recognition-overlay.png'))
    all_cases = []
    for folder in folders:
        case = json.loads((folder/'result.json').read_text(encoding='utf8'))
        all_cases.append({'recordId': folder.name, 'folder': folder.name,
                          'prediction': case['predictedConstruction'],
                          'matchingLabels': case['nodeComparison']['matchingLabels'],
                          'truthNodes': case['nodeComparison']['truthNodes']})
    (args.output/'index.json').write_text(json.dumps({'selection': 'accumulated completed diagnostic selections', 'cases': all_cases}, ensure_ascii=False, indent=2), encoding='utf8')
    cards = ''.join(f'<figure><a href="{html.escape(p.name)}/canny-recognition-overlay.png"><img loading="lazy" src="{html.escape(p.name)}/canny-recognition-overlay.png"></a><figcaption>{html.escape(p.name)} <a href="{html.escape(p.name)}/ocr-search-rois.png">OCR ROI</a> <a href="{html.escape(p.name)}/canny-map-roi.png">Canny</a> <a href="{html.escape(p.name)}/registration-anchors.png">Registration</a></figcaption></figure>' for p in folders)
    (args.output/'index.html').write_text('<!doctype html><html lang="zh"><meta charset="utf-8"><title>Recognition diagnostics</title><style>body{font:14px sans-serif;background:#17191b;color:#eee;margin:20px}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,520px),1fr));gap:16px}figure{margin:0}img{width:100%;height:auto}a{color:#72d8ce}figcaption{padding:8px 0}</style><h1>识别诊断：Canny 实际文字框与预测</h1><main>'+cards+'</main></html>', encoding='utf8')


if __name__ == "__main__":
    main()
