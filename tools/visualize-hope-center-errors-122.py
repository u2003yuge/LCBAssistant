"""Visualize Hope-domain latent-centre selection failures from an eval report.

The report contains pixel-only inference results. Ground-truth domain slots and
the latent centre are loaded only after inference, solely for this diagnostic.
They are never passed back to the recognizer.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native.frame_geometry import normalize_capture  # noqa: E402

BUNDLE_DEFAULT = ROOT.parent / "blackstream-map-reproduction-20260906" / "blackstream-map-reproduction-20260906"
REPORT_DEFAULT = ROOT.parent / "outputs" / "task121-hope-prior.json"
OUTPUT_DEFAULT = ROOT.parent / "outputs" / "task122-hope-center-errors"
FONT_PATH = Path(r"C:\Windows\Fonts\msyh.ttc")
FONT = ImageFont.truetype(str(FONT_PATH), 19) if FONT_PATH.exists() else ImageFont.load_default()
SMALL = ImageFont.truetype(str(FONT_PATH), 14) if FONT_PATH.exists() else ImageFont.load_default()


def node_slot(node_id):
    row, column = node_id.removeprefix("node:r").split("c", 1)
    return int(column) - 1, int(row) - 1


def node_id(slot):
    column, row = map(int, slot)
    return f"node:r{row + 1}c{column + 1}"


def load_labels(path):
    payload = json.loads(path.read_text(encoding="utf8"))
    return {record["id"]: record for record in payload["records"]}


def draw_label(draw, xy, text, color, anchor="la", font=SMALL):
    bounds = draw.textbbox(xy, text, anchor=anchor, font=font)
    draw.rounded_rectangle((bounds[0] - 4, bounds[1] - 2, bounds[2] + 4, bounds[3] + 2),
                           radius=3, fill=(12, 15, 20, 220))
    draw.text(xy, text, anchor=anchor, font=font, fill=color)


def draw_cross(draw, point, radius, color, width=5):
    x, y = point
    draw.line((x - radius, y - radius, x + radius, y + radius), fill=color, width=width)
    draw.line((x - radius, y + radius, x + radius, y - radius), fill=color, width=width)


def add_candidate_panel(frame, sample, truth_center):
    canvas = Image.fromarray(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)).convert("RGBA")
    draw = ImageDraw.Draw(canvas, "RGBA")
    prediction = sample["analysis"]["variants"]["hope-prior-signed-mean"]
    empty_ids = set(sample["analysis"]["hopePrior"]["emptyNodeIds"])
    scores = {item["nodeId"]: (index + 1, item["score"])
              for index, item in enumerate(prediction.get("candidates", []))}
    selected = prediction.get("top1")
    pitch = float(sample["pitch"])
    radius = max(13, round(pitch * .20))

    for ident, point in sample["centers"].items():
        x, y = map(float, point)
        if ident not in empty_ids:
            draw.ellipse((x - 4, y - 4, x + 4, y + 4), fill=(155, 155, 155, 160))
            continue
        draw.ellipse((x - radius, y - radius, x + radius, y + radius),
                     outline=(60, 218, 235, 235), width=3)
        rank_score = scores.get(ident)
        text = ident.removeprefix("node:")
        if rank_score:
            text += f"  #{rank_score[0]} {rank_score[1]:+.4f}"
        draw_label(draw, (x, y + radius + 5), text, (110, 235, 245), "ma")

    selected_point = sample["centers"].get(selected)
    if selected_point:
        x, y = selected_point
        draw.ellipse((x - radius - 5, y - radius - 5, x + radius + 5, y + radius + 5),
                     outline=(255, 75, 75, 255), width=6)
        draw_cross(draw, (x, y), radius - 3, (255, 75, 75, 255))
        draw_label(draw, (x, y - radius - 13), "算法错误选择", (255, 100, 100), "ms", FONT)

    truth_point = sample["centers"].get(truth_center)
    if truth_point:
        x, y = truth_point
        draw.ellipse((x - radius - 5, y - radius - 5, x + radius + 5, y + radius + 5),
                     outline=(80, 235, 125, 255), width=6)
        draw_label(draw, (x, y - radius - 13), "正确隐含中心（评测后叠加）", (100, 245, 140), "ms", FONT)

    prior = sample["analysis"]["hopePrior"]
    draw.rectangle((8, 7, 705, 71), fill=(10, 13, 18, 225))
    draw.text((18, 14), "希望的沃土：空节点中心候选与边界评分排名", font=FONT, fill=(255, 255, 255))
    draw.text((18, 43), f"N{prior['difficulty']} · 曼哈顿半径 {prior['radius']} · 青色=已识别空节点",
              font=SMALL, fill=(220, 225, 230))
    return canvas


def add_region_panel(frame, sample, label):
    canvas = Image.fromarray(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)).convert("RGBA")
    draw = ImageDraw.Draw(canvas, "RGBA")
    prediction = sample["analysis"]["variants"]["hope-prior-signed-mean"]
    predicted = set(prediction.get("affectedNodeHypothesis", []))
    truth = {node_id(slot) for slot in label.get("domainSlots", [])}
    pitch = float(sample["pitch"])
    radius = max(10, round(pitch * .16))

    for ident, point in sample["centers"].items():
        x, y = point
        in_pred, in_truth = ident in predicted, ident in truth
        if in_pred and in_truth:
            color, fill = (255, 220, 65, 255), (255, 220, 65, 105)
        elif in_pred:
            color, fill = (255, 75, 75, 255), (255, 75, 75, 110)
        elif in_truth:
            color, fill = (65, 235, 120, 255), (65, 235, 120, 110)
        else:
            color, fill = (145, 145, 145, 125), (0, 0, 0, 0)
        draw.ellipse((x - radius, y - radius, x + radius, y + radius), fill=fill, outline=color, width=3)

    draw.rectangle((8, 7, 725, 71), fill=(10, 13, 18, 225))
    draw.text((18, 14), "影响区域对照（真值只用于评测可视化）", font=FONT, fill=(255, 255, 255))
    draw.text((18, 43), "黄色=重合 · 红色=误报 · 绿色=漏报 · 灰色=域外", font=SMALL,
              fill=(220, 225, 230))
    return canvas, predicted, truth


def save_crop(frame, point, pitch, path):
    x, y = map(round, point)
    half = max(55, round(float(pitch) * .65))
    crop = frame[max(0, y - half):min(frame.shape[0], y + half),
                 max(0, x - half):min(frame.shape[1], x + half)]
    cv2.imencode(".png", crop)[1].tofile(path)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--report", type=Path, default=REPORT_DEFAULT)
    parser.add_argument("--bundle", type=Path, default=BUNDLE_DEFAULT)
    parser.add_argument("--output", type=Path, default=OUTPUT_DEFAULT)
    args = parser.parse_args()

    report = json.loads(args.report.read_text(encoding="utf8"))
    labels = load_labels(args.bundle / "annotations" / "ideal" / "human-review-normalized.json")
    manifest = json.loads((args.bundle / "dataset-manifest.json").read_text(encoding="utf8"))
    image_paths = {item["recordId"]: args.bundle / item["image"] for item in manifest["records"]}
    args.output.mkdir(parents=True, exist_ok=True)
    results = []

    for sample in report["samples"]:
        label = labels.get(sample["recordId"])
        if not label or label.get("kind") != "hope" or label.get("domainVisibility") != "visible":
            continue
        prediction = sample["analysis"]["variants"].get("hope-prior-signed-mean")
        if not prediction:
            continue
        predicted = set(prediction.get("affectedNodeHypothesis", []))
        truth = {node_id(slot) for slot in label.get("domainSlots", [])}
        if predicted == truth:
            continue

        source = cv2.imdecode(np.fromfile(image_paths[sample["recordId"]], np.uint8), cv2.IMREAD_COLOR)
        frame, _ = normalize_capture(source)
        truth_center = node_id(label["sourceSlot"])
        selected = prediction.get("top1")
        folder = args.output / f"{len(results) + 1:03d}-{sample['recordId']}"
        folder.mkdir(parents=True, exist_ok=True)

        left = add_candidate_panel(frame, sample, truth_center)
        right, predicted, truth = add_region_panel(frame, sample, label)
        overview = Image.new("RGB", (left.width + right.width, left.height), (0, 0, 0))
        overview.paste(left.convert("RGB"), (0, 0))
        overview.paste(right.convert("RGB"), (left.width, 0))
        overview.save(folder / "center-selection-error.png")
        if selected in sample["centers"]:
            save_crop(frame, sample["centers"][selected], sample["pitch"], folder / "selected-center-crop.png")
        if truth_center in sample["centers"]:
            save_crop(frame, sample["centers"][truth_center], sample["pitch"], folder / "expected-center-crop.png")

        evidence = {
            "recordId": sample["recordId"],
            "difficulty": sample["analysis"]["hopePrior"]["difficulty"],
            "radius": sample["analysis"]["hopePrior"]["radius"],
            "metric": "manhattan",
            "selectedCenter": selected,
            "expectedLatentCenterForEvaluationOnly": truth_center,
            "expectedCenterWasRecognizedAsEmpty": truth_center in sample["analysis"]["hopePrior"]["emptyNodeIds"],
            "emptyNodeCandidates": sample["analysis"]["hopePrior"]["emptyNodeIds"],
            "rankedCandidates": prediction.get("candidates", []),
            "falsePositiveNodes": sorted(predicted - truth),
            "falseNegativeNodes": sorted(truth - predicted),
            "scope": "ground truth loaded after pixel inference, for visualization only",
        }
        (folder / "evidence.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2), encoding="utf8")
        results.append(evidence)

    cards = "".join(
        f'<figure><a href="{index + 1:03d}-{item["recordId"]}/center-selection-error.png">'
        f'<img src="{index + 1:03d}-{item["recordId"]}/center-selection-error.png"></a>'
        f'<figcaption>{item["recordId"]}: selected {item["selectedCenter"]}, expected '
        f'{item["expectedLatentCenterForEvaluationOnly"]} · '
        f'<a href="{index + 1:03d}-{item["recordId"]}/selected-center-crop.png">错误中心裁剪</a> · '
        f'<a href="{index + 1:03d}-{item["recordId"]}/expected-center-crop.png">正确中心裁剪</a> · '
        f'<a href="{index + 1:03d}-{item["recordId"]}/evidence.json">证据</a></figcaption></figure>'
        for index, item in enumerate(results))
    (args.output / "index.html").write_text(
        '<!doctype html><html lang="zh"><meta charset="utf-8"><title>希望的沃土中心错误</title>'
        '<style>body{font:15px sans-serif;background:#14171b;color:#eee;margin:20px}'
        'main{display:grid;gap:22px}figure{margin:0}img{width:100%;height:auto;display:block}'
        'a{color:#70d8ee}'
        'figcaption{padding:8px 0 2px}</style><h1>希望的沃土：隐含空节点中心选择错误</h1>'
        '<p>左侧是空节点候选和边界评分；右侧是预测/真实区域对照。真值仅在推理结束后叠加。</p>'
        f'<main>{cards}</main></html>', encoding="utf8")
    (args.output / "summary.json").write_text(json.dumps({"failures": results}, ensure_ascii=False, indent=2),
                                                encoding="utf8")
    print(json.dumps({"rendered": len(results), "output": str(args.output),
                      "cases": [{"recordId": item["recordId"], "selected": item["selectedCenter"],
                                 "expected": item["expectedLatentCenterForEvaluationOnly"],
                                 "expectedWasEmpty": item["expectedCenterWasRecognizedAsEmpty"]}
                                for item in results]}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
