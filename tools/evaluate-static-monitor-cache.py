"""Benchmark conservative static-map reuse without reading annotations."""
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


def request_for(image_data, cache_key):
    catalog = json.loads((ROOT / "config" / "map-constructions.json").read_text(encoding="utf-8"))
    nodes = json.loads((ROOT / "config" / "node-recognition.json").read_text(encoding="utf-8"))
    lexicon = sorted({item["displayName"] for item in nodes["templates"] if item["semanticType"] != "empty"})
    player_manifest = json.loads((ROOT / "config" / "assets.json").read_text(encoding="utf-8"))
    player_templates = []
    for key, asset in player_manifest.get("recognition", {}).get("player", {}).items():
        if asset.get("path"):
            player_templates.append({"id": f"player-{key}", "assetKey": f"player{key[:1].upper()}{key[1:]}", "path": f"assets/{str(asset['path']).replace('assets/', '').replace('assets\\\\', '')}"})
    return {"imageDataUrl": image_data, "normalizeFrame": False,
            "recognizeConstruction": True, "autoNodeSemantics": True,
            "autoPlayerGrid": True, "playerTemplates": player_templates,
            "playerRegion": {"x": 79, "y": 95, "width": 1022, "height": 504},
            "playerThreshold": .48,
            "reuseStaticRecognition": True, "staticCacheKey": cache_key,
            "constructionCatalog": catalog["constructions"], "nodeLexicon": lexicon,
            "batchMaxWidth": 96,
            "regions": [{"id": "actionPoints", "withoutDet": True, "digitOnly": True,
                         "roi": {"x": 1152, "y": 114, "width": 58, "height": 82}}]}


def normalized_data(path):
    image = cv2.imdecode(np.frombuffer(path.read_bytes(), np.uint8), cv2.IMREAD_COLOR)
    image, _ = native.normalize_input_frame(image)
    return base64.b64encode(cv2.imencode(".png", image)[1]).decode("ascii")


def player_request(image_data, construction, marker_path):
    seed = SEEDS.get(f"{construction['rows']}x{construction['columns']}")
    if not seed:
        return None
    ox, oy, sx, sy = seed
    candidates = []
    for node in construction["nodes"]:
        cx = round(ox + (node["column"] - 1) * sx)
        cy = round(oy + (node["row"] - 1) * sy)
        candidates.append({"id": node["id"], "roi": {
            "x": cx - 58, "y": cy - 70, "width": 116, "height": 140}})
    return {"imageDataUrl": f"data:image/png;base64,{image_data}",
            "templates": [{"id": "player-currentMarker", "assetKey": "playerCurrentMarker",
                           "absolutePath": str(marker_path)}],
            "candidates": candidates, "playerOnly": True, "fastPlayerGrid": True, "threshold": .48}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("dataset", type=Path, nargs="?", default=ROOT.parent / "示例")
    parser.add_argument("--repeats", type=int, default=10)
    parser.add_argument("--output", type=Path, default=ROOT.parent / "outputs" / "static-monitor-cache.json")
    args = parser.parse_args()
    paths = sorted(args.dataset.glob("*.png"))
    catalog = json.loads((ROOT / "config" / "map-constructions.json").read_text(encoding="utf-8"))
    by_id = {item["id"]: item for item in catalog["constructions"]}
    marker_path = ROOT / "assets" / "recognition" / "maa" / "blackflow" / "current_marker.png"
    records, hit_times, full_times, player_times, combined_times = [], [], [], [], []
    player_cache_hits = 0
    for index, path in enumerate(paths):
        image_data = normalized_data(path)
        request = request_for(image_data, f"benchmark-{index}")
        full = native.process(request)
        full_times.append(full["elapsedMs"])
        expected = [(item["id"], item["text"]) for item in full["results"] if str(item["id"]).startswith("node:")]
        hits, identical = [], True
        for _ in range(args.repeats):
            result = native.process(request)
            construction = by_id.get(result.get("autoConstructionId"))
            hits.append(result)
            actual = [(item["id"], item["text"]) for item in result["results"] if str(item["id"]).startswith("node:")]
            identical = identical and actual == expected
            if result.get("staticCache", {}).get("hit"):
                hit_times.append(result["elapsedMs"])
                player_scan = result.get("playerScan") or {}
                if player_scan.get("cached"):
                    player_cache_hits += 1
                else:
                    player_times.append(float(player_scan.get("elapsedMs", 0)))
                combined_times.append(result["elapsedMs"])
        records.append({"case": index, "construction": full.get("autoConstructionId"),
                        "fullMs": full["elapsedMs"], "cacheHits": sum(item["staticCache"]["hit"] for item in hits),
                        "identical": identical, "hitTimesMs": [item["elapsedMs"] for item in hits],
                        "playerCacheHits": sum(bool((item.get("playerScan") or {}).get("cached")) for item in hits),
                        "playerRefreshes": sum(bool(item.get("staticCache", {}).get("constructionHit"))
                                              and not bool((item.get("playerScan") or {}).get("cached"))
                                              for item in hits)})
    result = {"sampleCount": len(paths), "repeats": args.repeats,
              "identicalNodeResults": all(item["identical"] for item in records),
              "cacheHitRate": len(hit_times) / max(1, len(paths) * args.repeats),
              "full": {"meanMs": statistics.mean(full_times), "p50Ms": percentile(full_times, .5), "p95Ms": percentile(full_times, .95)},
              "cacheHit": {"meanMs": statistics.mean(hit_times), "p50Ms": percentile(hit_times, .5), "p95Ms": percentile(hit_times, .95)},
              "playerCacheHitRate": player_cache_hits / max(1, len(paths) * args.repeats),
              "playerGridScanOnStateChange": ({"meanMs": statistics.mean(player_times), "p50Ms": percentile(player_times, .5), "p95Ms": percentile(player_times, .95)} if player_times else None),
              "cachedMonitorCore": {"meanMs": statistics.mean(combined_times), "p50Ms": percentile(combined_times, .5), "p95Ms": percentile(combined_times, .95),
                                    "theoreticalFpsAtMean": 1000 / statistics.mean(combined_times)},
              "records": records}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({key: result[key] for key in ("sampleCount", "repeats", "identicalNodeResults", "cacheHitRate", "playerCacheHitRate", "full", "cacheHit", "playerGridScanOnStateChange", "cachedMonitorCore")}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
