"""Measure cheap pixel evidence for skipping visually blank node-label ROIs."""
from __future__ import annotations

import importlib.util
import json
import re
from pathlib import Path

import cv2
import numpy as np


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location(
    "filled_node_ocr_experiment", ROOT / "tools" / "evaluate-filled-node-ocr-experiment.py")
experiment = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(experiment)


def features(crop):
    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)
    edge = cv2.Canny(cv2.GaussianBlur(gray, (3, 3), 0), 50, 150)
    white = ((gray > 105) & (hsv[:, :, 1] < 170)).astype(np.uint8)
    joined = cv2.dilate(edge, cv2.getStructuringElement(cv2.MORPH_RECT, (3, 2)))
    contours, _ = cv2.findContours(joined, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    boxes = [cv2.boundingRect(contour) for contour in contours]
    boxes = [box for box in boxes if box[2] >= 2 and box[3] >= 3 and box[2] * box[3] >= 8]
    if boxes:
        left = min(box[0] for box in boxes)
        right = max(box[0] + box[2] for box in boxes)
    else:
        left = right = 0
    return {"edgePixels": int(np.count_nonzero(edge)), "whitePixels": int(np.count_nonzero(white)),
            "componentCount": len(boxes), "horizontalSpan": right - left}


def main():
    dataset = ROOT.parent / "示例"
    catalog = json.loads((ROOT / "config" / "map-constructions.json").read_text(encoding="utf-8"))
    constructions = {item["id"]: item for item in catalog["constructions"]}
    records = []
    for image_path in sorted(dataset.glob("*.png")):
        if not image_path.with_suffix(".md").exists():
            continue
        match = re.match(r"([1-6][a-j])", image_path.stem)
        construction = constructions.get(match.group(1) if match else "")
        if not construction:
            continue
        image, _, _ = experiment.aligned_frame(experiment.decode(image_path), 1280)
        seed = experiment.SEEDS[f"{construction['rows']}x{construction['columns']}"]
        nodes = sorted(construction["nodes"], key=lambda item: (item["row"], item["column"]))
        truth = [value for row in experiment.parse_truth(image_path.with_suffix(".md")) for value in row]
        predictions = []
        for node in nodes:
            cx, cy = experiment.center(seed, node["row"], node["column"])
            crop = image[cy + 15:cy + 51, cx - 46:cx + 46]
            predictions.append(features(crop))
        for node, expected, result in zip(nodes, truth, predictions):
            records.append({"image": image_path.name, "row": node["row"], "column": node["column"],
                            "nonEmpty": expected != "空节点", **result})
    for key in ("edgePixels", "whitePixels", "componentCount", "horizontalSpan"):
        non_empty = sorted(item[key] for item in records if item["nonEmpty"])
        empty = sorted(item[key] for item in records if not item["nonEmpty"])
        print(json.dumps({"feature": key, "nonEmptyMin": min(non_empty),
                          "nonEmptyP05": non_empty[max(0, round(len(non_empty) * .05) - 1)],
                          "emptyMax": max(empty), "emptyP95": empty[min(len(empty) - 1, round(len(empty) * .95))]},
                         ensure_ascii=False))
    output = ROOT.parent / "outputs" / "node-ink-prefilter-features.json"
    output.write_text(json.dumps(records, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
