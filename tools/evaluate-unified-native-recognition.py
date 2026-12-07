"""Evaluate one native request that ranks construction then OCRs its node grid."""
from __future__ import annotations

import argparse
import base64
import importlib.util
import json
import re
import statistics
import sys
from collections import defaultdict
from pathlib import Path

import cv2


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native import paddleocr_recognizer as native  # noqa: E402

SPEC = importlib.util.spec_from_file_location(
    "filled_node_ocr_experiment", ROOT / "tools" / "evaluate-filled-node-ocr-experiment.py")
experiment = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(experiment)


def encode_frame(image, codec):
    """Encode one normalized frame using an explicit transport codec."""
    options = {
        "png": (".png", [], "image/png"),
        "webp-lossless": (".webp", [cv2.IMWRITE_WEBP_QUALITY, 101], "image/webp"),
        "webp-q100": (".webp", [cv2.IMWRITE_WEBP_QUALITY, 100], "image/webp"),
        "webp-q95": (".webp", [cv2.IMWRITE_WEBP_QUALITY, 95], "image/webp"),
        "jpeg-q95": (".jpg", [cv2.IMWRITE_JPEG_QUALITY, 95], "image/jpeg"),
    }
    extension, parameters, mime = options[codec]
    ok, encoded = cv2.imencode(extension, image, parameters)
    if not ok:
        raise RuntimeError(f"unable to encode normalized frame as {codec}")
    return base64.b64encode(encoded.tobytes()).decode("ascii"), mime, len(encoded)


def percentile(values, fraction):
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, max(0, round((len(ordered) - 1) * fraction)))] if ordered else 0


def parse_grid_id(value):
    # Public fixed-grid ids are ``r1c1``.  Accept the historical ``r1-c1``
    # spelling as an input-only compatibility form so old reports remain
    # readable without mis-scoring current OCR output as zero nodes.
    match = re.search(r"r(\d+)(?:-c|c)(\d+)$", str(value))
    return (int(match.group(1)), int(match.group(2))) if match else None


def score_nodes(results, truth_rows):
    predicted_rows = {}
    for item in results:
        if not str(item.get("id", "")).startswith("node:"):
            continue
        coordinate = parse_grid_id(item["id"])
        if not coordinate:
            continue
        predicted_rows.setdefault(coordinate[0], []).append((coordinate[1], item["text"]))
    expected = [value for row in truth_rows for value in row]
    predicted = []
    hits = 0
    non_empty_hits = 0
    non_empty_expected = 0
    rejected = 0
    confusion = defaultdict(lambda: defaultdict(int))
    empty_names = {"空节点", "林间空地"}
    unknown_names = {"未知节点", "unknown", "ambiguous", ""}
    for row_index, row in enumerate(truth_rows, 1):
        actual = [value for _, value in sorted(predicted_rows.get(row_index, []))]
        predicted.extend(actual)
        hits += sum(left == right for left, right in zip(row, actual))
        for position, expected_name in enumerate(row):
            predicted_name = actual[position] if position < len(actual) else "<missing>"
            confusion[expected_name][predicted_name] += 1
            if expected_name not in empty_names:
                non_empty_expected += 1
                non_empty_hits += int(expected_name == predicted_name)
            rejected += int(str(predicted_name).strip().lower() in unknown_names)
    return {"hits": hits, "expected": len(expected), "predicted": len(predicted),
            "exact": hits == len(expected) and len(predicted) == len(expected),
            "nonEmptyHits": non_empty_hits, "nonEmptyExpected": non_empty_expected,
            "rejected": rejected,
            "confusion": {truth: dict(values) for truth, values in confusion.items()}}


def evaluate(args):
    catalog = json.loads((ROOT / "config" / "map-constructions.json").read_text(encoding="utf-8"))
    node_config = json.loads((ROOT / "config" / "node-recognition.json").read_text(encoding="utf-8"))
    score_truth = json.loads((ROOT / "tests" / "fixtures" / "blind-eval-truth.json").read_text(encoding="utf-8"))
    lexicon = sorted({item["displayName"] for item in node_config["templates"]
                      if item["semanticType"] != "empty"})
    records = []
    image_paths = sorted(args.dataset.glob("*.png"))
    prepared = {}
    encoded_sizes = []
    if args.normalized_input:
        for image_path in image_paths:
            source = native.decode_image(base64.b64encode(image_path.read_bytes()).decode("ascii"))
            normalized, _ = native.normalize_input_frame(source)
            encoded, mime, size = encode_frame(normalized, args.codec)
            prepared[image_path] = f"data:{mime};base64,{encoded}"
            encoded_sizes.append(size)
    for run_index in range(args.runs):
        for image_path in image_paths:
            request = {
                "imageDataUrl": prepared.get(image_path) or base64.b64encode(image_path.read_bytes()).decode("ascii"),
                "normalizeFrame": not args.normalized_input,
                "recognizeConstruction": True,
                "autoNodeSemantics": True,
                "constructionCatalog": catalog["constructions"],
                "nodeLexicon": lexicon,
                "batchMaxWidth": args.batch_max_width,
                "regions": ([{"id": "actionPoints", "withoutDet": True, "digitOnly": True,
                              "roi": {"x": 1152, "y": 114, "width": 58, "height": 82}}]
                            if args.with_action else []),
            }
            result = native.process(request)
            record = {
                "image": image_path.name, "run": run_index + 1,
                "construction": result.get("autoConstructionId"),
                "top3": result.get("constructionRanking", {}).get("candidates", []),
                "elapsedMs": result["elapsedMs"],
                "constructionElapsedMs": result.get("constructionRanking", {}).get("elapsedMs", 0),
                "nodeElapsedMs": result.get("batchElapsedMs", 0),
                "nodeCount": result.get("nodeBatchSize", 0),
                "fallbackCount": result.get("fallbackCount", 0),
                "prefilteredEmptyCount": result.get("prefilteredEmptyCount", 0),
                # The sidecar derives these only from the current frame. Keep
                # them in the evaluator so latency changes can be attributed
                # to prefiltering or ambiguity recovery, not guessed from a
                # single aggregate OCR duration.
                "nodeDecisionCounts": result.get("nodeDecisionCounts", {}),
                "actionPoints": next((int(item["text"]) for item in result["results"]
                                      if item.get("id") == "actionPoints" and str(item.get("text", "")).isdigit()), None),
                "timings": result.get("timings", {}),
            }
            # Annotations are opened only after native pixel inference.
            annotation = image_path.with_suffix(".md")
            if annotation.exists():
                truth_rows = experiment.parse_truth(annotation)
                heading = re.search(r"^#{1,6}\s+([1-6][a-j])", annotation.read_text(encoding="utf-8"), re.M)
                truth_construction = heading.group(1) if heading else None
                record["truthConstruction"] = truth_construction
                record["constructionCorrect"] = truth_construction == record["construction"] if truth_construction else None
                record["constructionTop3Correct"] = (any(item.get("id") == truth_construction
                                                        for item in record["top3"])
                                                    if truth_construction else None)
                record["nodes"] = score_nodes(result["results"], truth_rows)
                action_match = re.search(r"(?:行动力|行动点|AP)\s*[:：]?\s*(\d{1,2})",
                                         annotation.read_text(encoding="utf-8"), re.I)
                record["truthActionPoints"] = int(action_match.group(1)) if action_match else None
                fixture_action = score_truth.get("cases", {}).get(image_path.stem, {}).get("actionPoints")
                if record["truthActionPoints"] is None and isinstance(fixture_action, int):
                    record["truthActionPoints"] = fixture_action
                record["actionPointCorrect"] = (record["actionPoints"] == record["truthActionPoints"]
                                                if record["truthActionPoints"] is not None else None)
            if "truthActionPoints" not in record:
                fixture_action = score_truth.get("cases", {}).get(image_path.stem, {}).get("actionPoints")
                if isinstance(fixture_action, int):
                    record["truthActionPoints"] = fixture_action
                    record["actionPointCorrect"] = record["actionPoints"] == fixture_action
            records.append(record)
    supervised = [item for item in records if item.get("truthConstruction")]
    node_records = [item for item in records if item.get("nodes")]
    hits = sum(item["nodes"]["hits"] for item in node_records)
    expected = sum(item["nodes"]["expected"] for item in node_records)
    predicted = sum(item["nodes"]["predicted"] for item in node_records)
    non_empty_hits = sum(item["nodes"]["nonEmptyHits"] for item in node_records)
    non_empty_expected = sum(item["nodes"]["nonEmptyExpected"] for item in node_records)
    rejected = sum(item["nodes"]["rejected"] for item in node_records)
    conditional_records = [item for item in node_records if item.get("constructionCorrect") is True]
    conditional_hits = sum(item["nodes"]["hits"] for item in conditional_records)
    conditional_expected = sum(item["nodes"]["expected"] for item in conditional_records)
    conditional_predicted = sum(item["nodes"]["predicted"] for item in conditional_records)
    construction_confusion = defaultdict(lambda: defaultdict(int))
    node_confusion = defaultdict(lambda: defaultdict(int))
    node_decision_counts = defaultdict(int)
    for item in supervised:
        construction_confusion[item["truthConstruction"]][item["construction"]] += 1
    for item in node_records:
        for truth_name, predictions in item["nodes"]["confusion"].items():
            for prediction, count in predictions.items():
                node_confusion[truth_name][prediction] += count
    for item in records:
        for decision, count in item.get("nodeDecisionCounts", {}).items():
            node_decision_counts[str(decision)] += int(count)
    timings = [item["elapsedMs"] for item in records]
    phase_metrics = {}
    phase_names = sorted({name for item in records for name in item.get("timings", {})})
    for name in phase_names:
        values = [float(item.get("timings", {}).get(name, 0.0)) for item in records]
        phase_metrics[name] = {"meanMs": statistics.mean(values),
                               "p50Ms": percentile(values, .5),
                               "p95Ms": percentile(values, .95)}
    action_records = [item for item in records if item.get("truthActionPoints") is not None]
    return {
        "scope": "single native request: Canny construction ranking then fixed-grid node OCR",
        "provider": native.REC_SESSION.get_providers()[0],
        "runs": args.runs, "sampleCount": len(records), "normalizedInput": args.normalized_input,
        "transportCodec": args.codec if args.normalized_input else "source",
        "encodedBytesMean": statistics.mean(encoded_sizes) if encoded_sizes else None,
        "includesActionOcr": args.with_action,
        "metrics": {
            "constructionAccuracy": sum(item["constructionCorrect"] for item in supervised) / max(1, len(supervised)),
            "constructionTop3Accuracy": (sum(item.get("constructionTop3Correct", False) for item in supervised)
                                         / max(1, len(supervised))),
            "nodePrecision": hits / max(1, predicted), "nodeRecall": hits / max(1, expected),
            "nodeF1": (2 * hits / max(1, predicted + expected)) if hits else 0,
            "nonEmptyNodeAccuracy": non_empty_hits / max(1, non_empty_expected),
            "conditionalNodeF1": (2 * conditional_hits / max(1, conditional_predicted + conditional_expected)
                                  if conditional_hits else 0),
            "exactNodeMapAccuracy": sum(item["nodes"]["exact"] for item in node_records) / max(1, len(node_records)),
            "nodeHits": hits, "nodeExpected": expected, "nodePredicted": predicted,
            "rejectedNodes": rejected, "rejectionRate": rejected / max(1, expected),
            "actionPointAccuracy": (sum(item["actionPointCorrect"] for item in action_records)
                                    / max(1, len(action_records))),
            "actionPointCases": len(action_records),
            "constructionConfusion": {truth: dict(values) for truth, values in construction_confusion.items()},
            "nodeConfusion": {truth: dict(values) for truth, values in node_confusion.items()},
            "nodeDecisionCounts": dict(sorted(node_decision_counts.items())),
        },
        "timing": {"meanMs": statistics.mean(timings), "p50Ms": percentile(timings, .5),
                   "p95Ms": percentile(timings, .95), "phases": phase_metrics},
        "records": records,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("dataset", type=Path, nargs="?", default=ROOT.parent / "示例")
    parser.add_argument("--runs", type=int, default=1)
    parser.add_argument("--normalized-input", action="store_true",
                        help="benchmark the desktop contract that sends an existing 1280x720 frame")
    parser.add_argument("--codec", choices=("png", "webp-lossless", "webp-q100", "webp-q95", "jpeg-q95"),
                        default="png", help="transport encoding for normalized frames")
    parser.add_argument("--with-action", action="store_true",
                        help="include the production action-point OCR ROI in the same request")
    parser.add_argument("--batch-max-width", type=int, default=96,
                        help="fixed padded width for MAA recognition batches (diagnostic; production default 96)")
    parser.add_argument("--output", type=Path,
                        default=ROOT.parent / "outputs" / "unified-native-recognition-results.json")
    args = parser.parse_args()
    result = evaluate(args)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({key: result[key] for key in ("scope", "provider", "runs", "sampleCount", "metrics", "timing")},
                     ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
