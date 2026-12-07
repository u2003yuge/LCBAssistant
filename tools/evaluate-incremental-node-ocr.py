"""Measure OCR work after one fixed-grid text strip changes without labels."""
from __future__ import annotations

import argparse
import base64
import json
import statistics
import sys
from pathlib import Path

import cv2
import numpy as np


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native import paddleocr_recognizer as native  # noqa: E402
from recognition.native.canny_construction_recognizer import SEEDS  # noqa: E402


def percentile(values, fraction):
    values = sorted(values)
    return values[min(len(values) - 1, round((len(values) - 1) * fraction))] if values else 0


def image_data(image):
    ok, encoded = cv2.imencode(".png", image)
    if not ok:
        raise RuntimeError("could not encode normalized frame")
    return base64.b64encode(encoded).decode("ascii")


def make_request(payload, catalog, lexicon, key):
    return {"imageDataUrl": payload, "normalizeFrame": False,
            "recognizeConstruction": True, "autoNodeSemantics": True,
            "reuseStaticRecognition": True, "staticCacheKey": key,
            "constructionCatalog": catalog, "nodeLexicon": lexicon,
            "batchMaxWidth": 96,
            "regions": [{"id": "actionPoints", "withoutDet": True, "digitOnly": True,
                         "roi": {"x": 1152, "y": 114, "width": 58, "height": 82}}]}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("dataset", type=Path, nargs="?", default=ROOT.parent / "示例")
    parser.add_argument("--output", type=Path,
                        default=ROOT.parent / "outputs" / "incremental-node-ocr.json")
    args = parser.parse_args()
    config = json.loads((ROOT / "config" / "map-constructions.json").read_text(encoding="utf-8"))
    node_config = json.loads((ROOT / "config" / "node-recognition.json").read_text(encoding="utf-8"))
    lexicon = sorted({item["displayName"] for item in node_config["templates"]
                      if item["semanticType"] != "empty"})
    records, timings = [], []
    for case_index, path in enumerate(sorted(args.dataset.glob("*.png"))):
        image = cv2.imdecode(np.frombuffer(path.read_bytes(), np.uint8), cv2.IMREAD_COLOR)
        image, _ = native.normalize_input_frame(image)
        base_request = make_request(image_data(image), config["constructions"], lexicon, f"incremental-{case_index}")
        base = native.process(base_request)
        construction = next((item for item in config["constructions"]
                             if item["id"] == base.get("autoConstructionId")), None)
        if not construction or len(construction["nodes"]) < 2:
            continue
        seed = SEEDS.get(f"{construction['rows']}x{construction['columns']}")
        if not seed:
            continue
        ox, oy, sx, sy = seed
        target = sorted(construction["nodes"], key=lambda item: (item["row"], item["column"]))[0]
        target_cx = round(ox + (target["column"] - 1) * sx)
        target_cy = round(oy + (target["row"] - 1) * sy)
        changed = image.copy()
        # Change only one text band, deliberately leaving node art and roads
        # untouched. A deterministic ink patch avoids cases where two empty
        # labels are accidentally identical. This is workload-only, never an
        # annotation-based semantic accuracy evaluation.
        changed[target_cy + 21:target_cy + 43, target_cx - 35:target_cx + 35] = 245
        changed_request = make_request(image_data(changed), config["constructions"], lexicon, f"incremental-{case_index}")
        result = native.process(changed_request)
        base_nodes = {item["id"]: item.get("text") for item in base["results"] if item["id"].startswith("node:")}
        changed_nodes = {item["id"]: item.get("text") for item in result["results"] if item["id"].startswith("node:")}
        target_id = f"node:r{int(target['row'])}c{int(target['column'])}"
        unchanged = all(base_nodes.get(key) == changed_nodes.get(key)
                        for key in base_nodes if key != target_id)
        cache = result.get("staticCache", {})
        record = {"construction": construction["id"], "target": target_id,
                  "constructionHit": cache.get("constructionHit"),
                  "changedNodeIds": cache.get("changedNodeIds"),
                  "nodeBatchSize": result.get("nodeBatchSize"),
                  "unchangedNodesIdentical": unchanged, "elapsedMs": result.get("elapsedMs")}
        records.append(record)
        timings.append(result.get("elapsedMs", 0))
    report = {"scope": "synthetic single fixed-grid text-band replacement; no annotations used",
              "cases": len(records),
              "constructionCacheHits": sum(bool(item["constructionHit"]) for item in records),
              "singleNodeBatches": sum(item["nodeBatchSize"] == 1 for item in records),
              "unchangedNodeMaps": sum(bool(item["unchangedNodesIdentical"]) for item in records),
              "timing": {"meanMs": statistics.mean(timings) if timings else 0,
                         "p50Ms": percentile(timings, .5), "p95Ms": percentile(timings, .95)},
              "records": records}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({key: report[key] for key in report if key != "records"}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
