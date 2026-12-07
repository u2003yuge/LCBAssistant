"""Evaluate native recognition under deterministic pixel perturbations.

Inference receives transformed pixels plus the public construction catalog and
node lexicon. Filenames and Markdown annotations are opened only after every
variant has been recognized, solely for scoring.
"""
from __future__ import annotations

import argparse
import base64
import importlib.util
import json
import re
import statistics
import sys
from pathlib import Path

import cv2
import numpy as np


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native import paddleocr_recognizer as native  # noqa: E402

EVALUATOR_SPEC = importlib.util.spec_from_file_location(
    "unified_evaluator", ROOT / "tools" / "evaluate-unified-native-recognition.py")
evaluator = importlib.util.module_from_spec(EVALUATOR_SPEC)
EVALUATOR_SPEC.loader.exec_module(evaluator)
EXPERIMENT_SPEC = importlib.util.spec_from_file_location(
    "filled_node_ocr_experiment", ROOT / "tools" / "evaluate-filled-node-ocr-experiment.py")
experiment = importlib.util.module_from_spec(EXPERIMENT_SPEC)
EXPERIMENT_SPEC.loader.exec_module(experiment)


def encode(image: np.ndarray) -> str:
    success, payload = cv2.imencode(".png", image)
    if not success:
        raise ValueError("failed to encode transformed image")
    return base64.b64encode(payload.tobytes()).decode("ascii")


def transform(image: np.ndarray, variant: str) -> np.ndarray:
    if variant == "reference":
        return image
    if variant == "brightness-80":
        return cv2.convertScaleAbs(image, alpha=.80, beta=0)
    if variant == "brightness-120":
        return cv2.convertScaleAbs(image, alpha=1.20, beta=0)
    if variant == "contrast-low":
        return np.clip((image.astype(np.float32) - 127.5) * .82 + 127.5, 0, 255).astype(np.uint8)
    if variant == "contrast-high":
        return np.clip((image.astype(np.float32) - 127.5) * 1.18 + 127.5, 0, 255).astype(np.uint8)
    if variant == "resolution-75":
        small = cv2.resize(image, (960, 540), interpolation=cv2.INTER_AREA)
        return cv2.resize(small, (1280, 720), interpolation=cv2.INTER_CUBIC)
    raise ValueError(f"unknown variant: {variant}")


def percentile(values: list[float], fraction: float) -> float:
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, max(0, round((len(ordered) - 1) * fraction)))] if ordered else 0.0


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("dataset", type=Path, nargs="?", default=ROOT.parent / "示例")
    parser.add_argument("--output", type=Path,
                        default=ROOT.parent / "outputs" / "recognition-robustness-results.json")
    args = parser.parse_args()
    catalog = json.loads((ROOT / "config" / "map-constructions.json").read_text(encoding="utf-8"))
    node_config = json.loads((ROOT / "config" / "node-recognition.json").read_text(encoding="utf-8"))
    lexicon = sorted({item["displayName"] for item in node_config["templates"]
                      if item["semanticType"] != "empty"})
    variants = ["reference", "brightness-80", "brightness-120", "contrast-low",
                "contrast-high", "resolution-75"]
    records = []
    supervised_paths = [path for path in sorted(args.dataset.glob("*.png"))
                        if path.with_suffix(".md").exists()]
    # Pixel inference is completed for the entire matrix before annotations
    # are opened. The request deliberately contains no path or case identity.
    for image_path in supervised_paths:
        source = native.decode_image(base64.b64encode(image_path.read_bytes()).decode("ascii"))
        normalized, _ = native.normalize_input_frame(source)
        for variant in variants:
            result = native.process({
                "imageDataUrl": encode(transform(normalized, variant)),
                "normalizeFrame": False,
                "recognizeConstruction": True,
                "autoNodeSemantics": True,
                "constructionCatalog": catalog["constructions"],
                "nodeLexicon": lexicon,
                "batchMaxWidth": 96,
                "regions": [{"id": "actionPoints", "withoutDet": True, "digitOnly": True,
                             "roi": {"x": 1152, "y": 114, "width": 58, "height": 82}}],
            })
            records.append({"path": image_path, "variant": variant, "result": result})

    output_records = []
    for record in records:
        annotation = record["path"].with_suffix(".md")
        truth_rows = experiment.parse_truth(annotation)
        heading = re.search(r"^#{1,6}\s+([1-6][a-j])",
                            annotation.read_text(encoding="utf-8"), re.M)
        truth_construction = heading.group(1) if heading else None
        node_score = evaluator.score_nodes(record["result"]["results"], truth_rows)
        output_records.append({
            "image": record["path"].name,
            "variant": record["variant"],
            "construction": record["result"].get("autoConstructionId"),
            "truthConstruction": truth_construction,
            "constructionCorrect": record["result"].get("autoConstructionId") == truth_construction,
            "nodes": node_score,
            "nodeResults": [item for item in record["result"].get("results", [])
                            if str(item.get("id", "")).startswith("node:")],
            "elapsedMs": record["result"].get("elapsedMs", 0),
            "timings": record["result"].get("timings", {}),
        })

    summaries = {}
    for variant in variants:
        subset = [item for item in output_records if item["variant"] == variant]
        hits = sum(item["nodes"]["hits"] for item in subset)
        expected = sum(item["nodes"]["expected"] for item in subset)
        predicted = sum(item["nodes"]["predicted"] for item in subset)
        timings = [float(item["elapsedMs"]) for item in subset]
        summaries[variant] = {
            "constructionAccuracy": sum(item["constructionCorrect"] for item in subset) / max(1, len(subset)),
            "nodePrecision": hits / max(1, predicted),
            "nodeRecall": hits / max(1, expected),
            "nodeF1": 2 * hits / max(1, predicted + expected),
            "exactNodeMapAccuracy": sum(item["nodes"]["exact"] for item in subset) / max(1, len(subset)),
            "meanMs": statistics.mean(timings),
            "p50Ms": percentile(timings, .5),
            "p95Ms": percentile(timings, .95),
        }
    result = {"scope": "synthetic pixel perturbation robustness; annotations loaded after inference",
              "variants": summaries, "records": output_records}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"scope": result["scope"], "variants": summaries}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
