"""Evaluate current-marker fixed-grid matching; annotations are scoring-only."""
from __future__ import annotations

import argparse
import base64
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
from recognition.native.canny_construction_recognizer import SEEDS, rank_constructions  # noqa: E402
from recognition.native.opencv_orb_matcher import process_request  # noqa: E402


def percentile(values, fraction):
    values = sorted(values)
    return values[min(len(values) - 1, round((len(values) - 1) * fraction))] if values else 0


def normalized_data(path):
    image = cv2.imdecode(np.frombuffer(path.read_bytes(), np.uint8), cv2.IMREAD_COLOR)
    image, _ = native.normalize_input_frame(image)
    return image, "data:image/png;base64," + base64.b64encode(cv2.imencode(".png", image)[1]).decode("ascii")


def player_request(data_url, construction):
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
    return {"imageDataUrl": data_url,
            "templates": [
                {"id": "player-focus", "assetKey": "playerFocus",
                 "absolutePath": str(ROOT / "assets" / "nodes" / "node_color" / "icon_empty_node_focus_view$0.png")},
                {"id": "player-currentMarker", "assetKey": "playerCurrentMarker",
                 "absolutePath": str(ROOT / "assets" / "recognition" / "maa" / "blackflow" / "current_marker.png")},
            ],
            "candidates": candidates, "playerOnly": True, "fastPlayerGrid": True, "threshold": .48}


def truth_from_annotation(path, construction):
    text = path.read_text(encoding="utf-8")
    rows = [line[2:].split("、") for line in text.splitlines() if line.startswith("- ")]
    for row_index, labels in enumerate(rows, 1):
        for offset, label in enumerate(labels):
            if "**" not in label:
                continue
            nodes = sorted((node for node in construction["nodes"] if node["row"] == row_index),
                           key=lambda node: node["column"])
            return nodes[offset]["id"] if offset < len(nodes) else None
    return None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("dataset", type=Path, nargs="?", default=ROOT.parent / "示例")
    parser.add_argument("--runs", type=int, default=5)
    parser.add_argument("--output", type=Path, default=ROOT.parent / "outputs" / "fast-player-grid.json")
    args = parser.parse_args()
    catalog = json.loads((ROOT / "config" / "map-constructions.json").read_text(encoding="utf-8"))["constructions"]
    by_id = {item["id"]: item for item in catalog}
    predictions = []
    for path in sorted(args.dataset.glob("*.png")):
        image, data_url = normalized_data(path)
        visual_id = rank_constructions(image, catalog)["candidates"][0]["id"]
        for run in range(args.runs):
            for mode, construction_id in (("visual", visual_id),):
                request = player_request(data_url, by_id[construction_id])
                result = process_request(request) if request else {"matches": [], "elapsedMs": 0}
                match = result.get("matches", [{}])[0] if result.get("matches") else {}
                predictions.append({"path": path, "run": run, "mode": mode,
                                    "construction": construction_id,
                                    "player": match.get("candidateId") if match.get("accepted") else None,
                                    "score": match.get("score"), "margin": match.get("margin"),
                                    "elapsedMs": result.get("elapsedMs", 0)})
    # Annotation identity and contents enter only after all pixel predictions.
    scored = []
    for item in predictions:
        annotation = item["path"].with_suffix(".md")
        if not annotation.exists():
            continue
        heading = re.search(r"^#{1,6}\s+([1-6][a-j])", annotation.read_text(encoding="utf-8"), re.M)
        if not heading or heading.group(1) not in by_id:
            continue
        truth_construction = by_id[heading.group(1)]
        truth_player = truth_from_annotation(annotation, truth_construction)
        if truth_player:
            scored.append({**item, "path": item["path"].name,
                           "truthConstruction": truth_construction["id"], "truthPlayer": truth_player,
                           "correct": item["construction"] == truth_construction["id"] and item["player"] == truth_player})
    times = [item["elapsedMs"] for item in predictions]
    result = {"runs": args.runs, "predictions": len(predictions), "scored": len(scored),
              "accuracy": sum(item["correct"] for item in scored) / max(1, len(scored)),
              "acceptedRate": sum(item["player"] is not None for item in predictions) / max(1, len(predictions)),
              "timing": {"meanMs": statistics.mean(times), "p50Ms": percentile(times, .5), "p95Ms": percentile(times, .95)},
              "records": scored}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
    print(json.dumps({key: result[key] for key in ("runs", "predictions", "scored", "accuracy", "acceptedRate", "timing")}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
