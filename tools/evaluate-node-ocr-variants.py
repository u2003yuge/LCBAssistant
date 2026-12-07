"""Pixel-only ablation for fixed-grid node label OCR.

The evaluator selects the grid from the local annotation harness, then sends
only image crops to the same MAA/PaddleOCR recognition session used by the
sidecar.  It never passes a filename, annotation, or sample identity to the
recognizer.  The variants are diagnostic; production remains the conservative
two-stage cascade until a variant wins both accuracy and latency.
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import re
import statistics
import sys
import time
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native import paddleocr_recognizer as ocr  # noqa: E402

SPEC = importlib.util.spec_from_file_location(
    "filled_node_ocr_experiment", ROOT / "tools" / "evaluate-filled-node-ocr-experiment.py")
experiment = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(experiment)


def percentile(values: list[float], fraction: float) -> float:
    ordered = sorted(values)
    if not ordered:
        return 0.0
    return ordered[min(len(ordered) - 1, round((len(ordered) - 1) * fraction))]


def clahe_view(crop: np.ndarray) -> np.ndarray:
    lab = cv2.cvtColor(crop, cv2.COLOR_BGR2LAB)
    lab[:, :, 0] = cv2.createCLAHE(clipLimit=1.6, tileGridSize=(4, 4)).apply(lab[:, :, 0])
    return cv2.cvtColor(lab, cv2.COLOR_LAB2BGR)


def unsharp_view(crop: np.ndarray) -> np.ndarray:
    blurred = cv2.GaussianBlur(crop, (0, 0), 1.1)
    return cv2.addWeighted(crop, 1.45, blurred, -0.45, 0)


def lanczos_view(crop: np.ndarray) -> np.ndarray:
    return cv2.resize(crop, None, fx=1.5, fy=1.5, interpolation=cv2.INTER_LANCZOS4)


def build_variants(crop: np.ndarray) -> dict[str, np.ndarray]:
    tight = ocr.tight_text_crop(crop, "canny-tight")
    standard = ocr.tight_text_crop(crop, "canny-tight-standard")
    high = cv2.resize(standard, None, fx=1.5, fy=1.5, interpolation=cv2.INTER_CUBIC)
    clahe = cv2.resize(clahe_view(standard), None, fx=1.5, fy=1.5,
                       interpolation=cv2.INTER_CUBIC)
    unsharp = cv2.resize(unsharp_view(standard), None, fx=1.5, fy=1.5,
                         interpolation=cv2.INTER_CUBIC)
    hybrid = ocr.hybrid_text_crop(crop)
    return {
        "canny-tight": tight,
        "canny-standard": standard,
        "highres-cubic": high,
        "highres-lanczos": lanczos_view(standard),
        "clahe-highres": clahe,
        "unsharp-highres": unsharp,
        "hybrid-canny-tophat": hybrid,
    }


def evaluate(args) -> dict:
    catalog = json.loads((ROOT / "config" / "map-constructions.json").read_text(encoding="utf-8"))
    constructions = {item["id"]: item for item in catalog["constructions"]}
    lexicon = sorted({experiment.normalize_name(value) for value in experiment.TEMPLATE_LABELS.values()
                      if experiment.normalize_name(value) != "空节点"})
    by_variant: dict[str, dict] = {}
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
        crops = []
        for node in nodes:
            cx, cy = experiment.center(seed, node["row"], node["column"])
            band = image[cy + 15:cy + 51, cx - 46:cx + 46]
            crops.append(build_variants(band))
        for name in crops[0]:
            variant_crops = [entry[name] for entry in crops]
            started = time.perf_counter()
            decoded = ocr.recognize_crops_batch(variant_crops, max_width=args.max_width)
            elapsed = (time.perf_counter() - started) * 1000
            predictions = [ocr.resolve_node_text(text, confidence, lexicon)["prediction"]
                           for text, confidence in decoded]
            item = by_variant.setdefault(name, {"correct": 0, "count": 0,
                                                 "nonEmptyCorrect": 0, "nonEmptyCount": 0,
                                                 "elapsedMs": []})
            item["correct"] += sum(prediction == expected for prediction, expected in zip(predictions, truth))
            non_empty = [index for index, expected in enumerate(truth) if expected != "空节点"]
            item["nonEmptyCorrect"] += sum(predictions[index] == truth[index] for index in non_empty)
            item["count"] += len(truth)
            item["nonEmptyCount"] += len(non_empty)
            item["elapsedMs"].append(elapsed)
    rows = []
    for name, item in by_variant.items():
        rows.append({"variant": name, "correct": item["correct"], "count": item["count"],
                     "accuracy": item["correct"] / max(1, item["count"]),
                     "nonEmptyCorrect": item["nonEmptyCorrect"],
                     "nonEmptyCount": item["nonEmptyCount"],
                     "nonEmptyAccuracy": item["nonEmptyCorrect"] / max(1, item["nonEmptyCount"]),
                     "meanMs": statistics.mean(item["elapsedMs"]) if item["elapsedMs"] else 0.0,
                     "p50Ms": percentile(item["elapsedMs"], .5),
                     "p95Ms": percentile(item["elapsedMs"], .95)})
    return {"scope": "fixed-grid node OCR pixel transform ablation",
            "provider": ocr.REC_SESSION.get_providers()[0], "maxWidth": args.max_width,
            "rows": rows}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("dataset", type=Path, nargs="?", default=ROOT.parent / "示例")
    parser.add_argument("--max-width", type=int, default=96)
    parser.add_argument("--output", type=Path,
                        default=ROOT.parent / "outputs" / "node-ocr-variants.json")
    args = parser.parse_args()
    result = evaluate(args)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
