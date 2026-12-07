"""Benchmark the production-shaped batched fixed-grid node OCR path.

The recognizer receives only aligned pixels, an explicit construction and a
controlled node lexicon.  Markdown annotations are loaded after inference and
are used only for scoring.  Construction selection by filename belongs to this
evaluation harness; production code must supply its visual construction result.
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
    index = min(len(ordered) - 1, max(0, round((len(ordered) - 1) * fraction)))
    return ordered[index]


def evaluate(args) -> dict:
    catalog = json.loads((ROOT / "config" / "map-constructions.json").read_text(encoding="utf-8"))
    constructions = {item["id"]: item for item in catalog["constructions"]}
    lexicon = sorted({experiment.normalize_name(value) for value in experiment.TEMPLATE_LABELS.values()
                      if experiment.normalize_name(value) != "空节点"})
    records = []
    image_paths = [path for path in sorted(args.dataset.glob("*.png"))
                   if path.with_suffix(".md").exists()]
    for run_index in range(args.runs):
      for image_path in image_paths:
        if not image_path.with_suffix(".md").exists():
            continue
        match = re.match(r"([1-6][a-j])", image_path.stem)
        construction = constructions.get(match.group(1) if match else "")
        if not construction:
            continue
        started = time.perf_counter()
        image, _, title_bar = experiment.aligned_frame(experiment.decode(image_path), 1280)
        seed = experiment.SEEDS[f"{construction['rows']}x{construction['columns']}"]
        nodes = sorted(construction["nodes"], key=lambda item: (item["row"], item["column"]))
        crop_started = time.perf_counter()
        regions = []
        for node in nodes:
            cx, cy = experiment.center(seed, node["row"], node["column"])
            regions.append({"id": f"r{node['row']}c{node['column']}",
                            "roi": {"x": cx - 46, "y": cy + 15,
                                    "width": 92, "height": 36}})
        crop_ms = (time.perf_counter() - crop_started) * 1000
        inference_started = time.perf_counter()
        decoded, fallback_count, prefiltered_count, cascade_ms = ocr.recognize_node_semantics_batch(
            image, regions, args.max_width, lexicon)
        inference_ms = (time.perf_counter() - inference_started) * 1000
        primary = [{"row": node["row"], "column": node["column"], **item["primary"]}
                   for node, item in zip(nodes, decoded)]
        cascade = [{"row": node["row"], "column": node["column"],
                    **item["semantic"], "decision": item["decision"],
                    "fallback": item["fallback"]}
                   for node, item in zip(nodes, decoded)]
        predictions = {"primary": primary, "cascade": cascade}
        inference_record = {
            "image": image_path.name, "construction": construction["id"],
            "run": run_index + 1,
            "detectedTitleBarPixels": title_bar, "nodeCount": len(nodes),
            "cropElapsedMs": round(crop_ms, 2), "inferenceElapsedMs": round(inference_ms, 2),
            "cascadeElapsedMs": round(cascade_ms, 2), "fallbackCount": fallback_count,
            "prefilteredEmptyCount": prefiltered_count,
            "totalElapsedMs": round((time.perf_counter() - started) * 1000, 2),
            "predictions": predictions,
        }
        # The annotation is deliberately opened after all pixel predictions.
        truth = [value for row in experiment.parse_truth(image_path.with_suffix(".md")) for value in row]
        metrics = {}
        for name, items in predictions.items():
            correct = sum(item["prediction"] == expected for item, expected in zip(items, truth))
            non_empty = [index for index, expected in enumerate(truth) if expected != "空节点"]
            non_empty_correct = sum(items[index]["prediction"] == truth[index] for index in non_empty)
            metrics[name] = {"correct": correct, "count": len(truth),
                             "accuracy": correct / max(1, len(truth)),
                             "nonEmptyCorrect": non_empty_correct, "nonEmptyCount": len(non_empty),
                             "nonEmptyAccuracy": non_empty_correct / max(1, len(non_empty))}
        inference_record["metrics"] = metrics
        records.append(inference_record)

    aggregate = {}
    for name in records[0]["predictions"] if records else []:
        correct = sum(record["metrics"][name]["correct"] for record in records)
        count = sum(record["metrics"][name]["count"] for record in records)
        non_empty_correct = sum(record["metrics"][name]["nonEmptyCorrect"] for record in records)
        non_empty_count = sum(record["metrics"][name]["nonEmptyCount"] for record in records)
        aggregate[name] = {"correct": correct, "count": count, "accuracy": correct / max(1, count),
                           "nonEmptyCorrect": non_empty_correct, "nonEmptyCount": non_empty_count,
                           "nonEmptyAccuracy": non_empty_correct / max(1, non_empty_count)}
    inference_times = [record["inferenceElapsedMs"] for record in records]
    total_times = [record["totalElapsedMs"] for record in records]
    return {
        "experiment": "batched fixed-grid compact node-label OCR",
        "scope": "node semantics conditional on the evaluation harness supplying the correct construction",
        "provider": ocr.REC_SESSION.get_providers()[0], "batchMaxWidth": args.max_width,
        "variants": ["canny-tight primary", "high-resolution/normalized ambiguity fallback"],
        "sampleCount": len(records), "nodeCount": sum(record["nodeCount"] for record in records),
        "aggregate": aggregate,
        "timing": {
            "inferenceMeanMs": round(statistics.mean(inference_times), 2) if inference_times else 0,
            "inferenceP50Ms": round(percentile(inference_times, .50), 2),
            "inferenceP95Ms": round(percentile(inference_times, .95), 2),
            "totalMeanMs": round(statistics.mean(total_times), 2) if total_times else 0,
            "totalP50Ms": round(percentile(total_times, .5), 2),
            "totalP95Ms": round(percentile(total_times, .95), 2),
        },
        "fallbackCount": sum(record["fallbackCount"] for record in records),
        "prefilteredEmptyCount": sum(record["prefilteredEmptyCount"] for record in records),
        "records": records,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("dataset", type=Path, nargs="?", default=ROOT.parent / "示例")
    parser.add_argument("--output", type=Path, default=ROOT.parent / "outputs" / "fast-node-ocr-results.json")
    parser.add_argument("--max-width", type=int, default=96)
    parser.add_argument("--runs", type=int, default=1,
                        help="repeat the dataset in one warm process for latency percentiles")
    args = parser.parse_args()
    result = evaluate(args)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({key: result[key] for key in ("scope", "provider", "batchMaxWidth", "sampleCount",
                                                    "nodeCount", "aggregate", "timing")},
                     ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
