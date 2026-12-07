"""Evaluate the cheap live-video change gate on real sequential frames.

Pixels are normalized and converted to signatures before temporal grouping or
review metadata is opened. The dataset has no frame-level map-transition gold,
so within-stream and cross-stream rates are explicitly reported as proxies,
never as accuracy.
"""
from __future__ import annotations

import argparse
import json
import statistics
import sys
import time
from collections import Counter, defaultdict
from itertools import combinations
from pathlib import Path

import cv2

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native.frame_geometry import normalize_capture  # noqa: E402
from recognition.native.paddleocr_recognizer import (  # noqa: E402
    static_frame_analysis,
    static_frame_signature,
)


def percentile(values: list[float], fraction: float) -> float:
    ordered = sorted(values)
    if not ordered:
        return 0.0
    return float(ordered[min(len(ordered) - 1, round((len(ordered) - 1) * fraction))])


def timing_summary(values: list[float]) -> dict:
    return {
        "meanMs": round(statistics.fmean(values), 3) if values else 0.0,
        "p50Ms": round(percentile(values, .50), 3),
        "p95Ms": round(percentile(values, .95), 3),
    }


def compare_pairs(pairs, signatures):
    rows = []
    timings = []
    for left, right in pairs:
        started = time.perf_counter()
        result = static_frame_analysis(signatures[left], signatures[right])
        timings.append((time.perf_counter() - started) * 1000)
        rows.append({"from": left, "to": right, **result})
    counts = Counter(row["changeClass"] for row in rows)
    return rows, {
        "pairs": len(rows),
        "classes": dict(sorted(counts.items())),
        "majorRate": round(counts["major"] / len(rows), 6) if rows else 0.0,
        "timing": timing_summary(timings),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--bundle", type=Path,
        default=ROOT.parent / "blackstream-map-reproduction-20260906" / "blackstream-map-reproduction-20260906")
    parser.add_argument(
        "--output", type=Path,
        default=ROOT.parent / "outputs" / "task124-video-change-gate.json")
    args = parser.parse_args()

    manifest = json.loads((args.bundle / "dataset-manifest.json").read_text(encoding="utf-8"))
    # Only image paths and stable opaque ids are retained before inference.
    # captureGroup, sourceSlot, labels and annotations are deliberately ignored.
    pixel_records = [
        (index, item["recordId"], args.bundle / item["image"])
        for index, item in enumerate(manifest["records"])
        if item.get("dataset") == "ideal-252" and item.get("medium") == "video-frame"
    ]
    signatures = {}
    normalize_times, signature_times = [], []
    failures = []
    for _, record_id, path in pixel_records:
        image = cv2.imread(str(path), cv2.IMREAD_COLOR)
        if image is None:
            failures.append({"recordId": record_id, "reason": "image-read-failed"})
            continue
        started = time.perf_counter()
        normalized, _ = normalize_capture(image)
        normalize_times.append((time.perf_counter() - started) * 1000)
        started = time.perf_counter()
        signatures[record_id] = static_frame_signature(normalized)
        signature_times.append((time.perf_counter() - started) * 1000)

    # Inference is complete. Temporal metadata is opened only to score/order
    # already-computed signatures; it never changes pixels, thresholds or output.
    review = json.loads(
        (args.bundle / "annotations" / "ideal" / "human-review-normalized.json")
        .read_text(encoding="utf-8"))
    review_by_id = {item["id"]: item for item in review["records"]}
    streams = defaultdict(list)
    for order, record_id, _ in pixel_records:
        if record_id not in signatures:
            continue
        item = review_by_id.get(record_id, {})
        stream = item.get("segmentGroup") or item.get("captureGroup")
        if stream:
            streams[str(stream)].append((order, record_id))
    for values in streams.values():
        values.sort()

    within_pairs = []
    for values in streams.values():
        ids = [record_id for _, record_id in values]
        within_pairs.extend(zip(ids, ids[1:]))
    first_frames = [values[0] for values in streams.values() if values]
    first_frames.sort()
    cross_pairs = list(zip(
        [record_id for _, record_id in first_frames],
        [record_id for _, record_id in first_frames[1:]]))
    manifest_by_id = {item["recordId"]: item for item in manifest["records"]}
    different_floor_pairs = [
        (left[1], right[1]) for left, right in combinations(first_frames, 2)
        if manifest_by_id.get(left[1], {}).get("floor") != manifest_by_id.get(right[1], {}).get("floor")
    ]

    within_rows, within_summary = compare_pairs(within_pairs, signatures)
    cross_rows, cross_summary = compare_pairs(cross_pairs, signatures)
    different_floor_rows, different_floor_summary = compare_pairs(different_floor_pairs, signatures)
    output = {
        "schemaVersion": "lcb-video-change-gate-evaluation@1",
        "method": "128x64 blurred grayscale + zero-mean normalized scene + Canny + 8x8 block change + 32-bin histogram",
        "dataBoundary": {
            "inferenceInputs": ["decoded pixels"],
            "openedAfterInference": ["segmentGroup", "captureGroup", "manifest order"],
            "notUsed": ["filename semantics", "sourceSlot", "domainSlots", "node labels", "history/memory"],
        },
        "frames": len(signatures),
        "streams": len(streams),
        "failures": failures,
        "frameTiming": {
            "normalize": timing_summary(normalize_times),
            "signature": timing_summary(signature_times),
        },
        "withinStream": {
            **within_summary,
            "interpretation": "Upper-bound false-alarm proxy; this dataset has no frame-level transition gold and a stream may contain a real transition.",
        },
        "crossStream": {
            **cross_summary,
            "interpretation": "Scene-change sensitivity proxy only; different videos can still show the same map.",
        },
        "differentFloor": {
            **different_floor_summary,
            "interpretation": "Stronger scene-change proxy: first frames from distinct streams with different reviewed floors. It is still not frame-level transition accuracy.",
        },
        "withinStreamPairs": within_rows,
        "crossStreamPairs": cross_rows,
        "differentFloorPairs": different_floor_rows,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(output, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({
        "output": str(args.output), "frames": len(signatures), "streams": len(streams),
        "withinStream": within_summary, "crossStream": cross_summary,
        "differentFloor": different_floor_summary,
        "frameTiming": output["frameTiming"], "failures": len(failures),
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
