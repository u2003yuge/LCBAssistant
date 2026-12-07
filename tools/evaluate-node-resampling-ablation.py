"""Ablate pre-OCR up/down sampling on fixed-grid Canny-tight node crops."""
from __future__ import annotations

import argparse
import importlib.util
import json
import re
import sys
import time
from pathlib import Path

import cv2


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native import paddleocr_recognizer as ocr  # noqa: E402

SPEC = importlib.util.spec_from_file_location(
    "filled_node_ocr_experiment", ROOT / "tools" / "evaluate-filled-node-ocr-experiment.py")
experiment = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(experiment)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("dataset", type=Path, nargs="?", default=ROOT.parent / "示例")
    args = parser.parse_args()
    catalog = json.loads((ROOT / "config" / "map-constructions.json").read_text(encoding="utf-8"))
    constructions = {item["id"]: item for item in catalog["constructions"]}
    lexicon = sorted({experiment.normalize_name(value) for value in experiment.TEMPLATE_LABELS.values()
                      if experiment.normalize_name(value) != "空节点"})
    scales = [.75, 1.0, 1.25, 1.5]
    totals = {scale: {"correct": 0, "count": 0, "elapsedMs": 0} for scale in scales}
    for image_path in sorted(args.dataset.glob("*.png")):
        annotation = image_path.with_suffix(".md")
        if not annotation.exists():
            continue
        match = re.match(r"([1-6][a-j])", image_path.stem)
        construction = constructions.get(match.group(1) if match else "")
        if not construction:
            continue
        image, _, _ = experiment.aligned_frame(experiment.decode(image_path), 1280)
        seed = experiment.SEEDS[f"{construction['rows']}x{construction['columns']}"]
        nodes = sorted(construction["nodes"], key=lambda item: (item["row"], item["column"]))
        truth = [value for row in experiment.parse_truth(annotation) for value in row]
        base = []
        for node in nodes:
            cx, cy = experiment.center(seed, node["row"], node["column"])
            band = image[cy + 15:cy + 51, cx - 46:cx + 46]
            base.append(ocr.tight_text_crop(band, "canny-tight"))
        for scale in scales:
            crops = base if scale == 1 else [cv2.resize(crop, None, fx=scale, fy=scale,
                                                        interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_CUBIC)
                                              for crop in base]
            started = time.perf_counter()
            decoded = ocr.recognize_crops_batch(crops, max_width=96)
            totals[scale]["elapsedMs"] += (time.perf_counter() - started) * 1000
            predictions = [ocr.resolve_node_text(text, confidence, lexicon)["prediction"]
                           for text, confidence in decoded]
            totals[scale]["correct"] += sum(prediction == expected for prediction, expected in zip(predictions, truth))
            totals[scale]["count"] += len(truth)
    for scale, result in totals.items():
        result["accuracy"] = result["correct"] / max(1, result["count"])
        result["scale"] = scale
        result["elapsedMs"] = round(result["elapsedMs"], 2)
    print(json.dumps(list(totals.values()), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
