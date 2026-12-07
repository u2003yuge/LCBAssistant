"""Print fixed-grid occupancy and road evidence for construction diagnostics.

The screenshot filename is used only to open the requested input. It is never
passed to the recognizer or used to select a construction. Optional candidate
ids control report formatting, not inference.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import cv2
import numpy as np


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native.canny_construction_recognizer import (  # noqa: E402
    build_feature_cache,
    parse_id,
    rank_constructions,
)
from recognition.native.paddleocr_recognizer import normalize_input_frame  # noqa: E402


def load_image(path: Path) -> np.ndarray:
    image = cv2.imdecode(np.frombuffer(path.read_bytes(), np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        raise ValueError(f"cannot decode {path}")
    return normalize_input_frame(image)[0]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("image", type=Path)
    parser.add_argument("--candidates", nargs="*", default=[])
    args = parser.parse_args()
    catalog = json.loads((ROOT / "config" / "map-constructions.json").read_text(encoding="utf-8"))["constructions"]
    image = load_image(args.image)
    cells, roads = build_feature_cache(image)
    ranking = rank_constructions(image, catalog)
    selected = [item for item in catalog if not args.candidates or item["id"] in args.candidates]
    report = {"ranking": ranking, "candidates": {}}
    for construction in selected:
        rows, columns = int(construction["rows"]), int(construction["columns"])
        valid = {(int(node["row"]), int(node["column"])) for node in construction["nodes"]}
        expected = {tuple(sorted((parse_id(first), parse_id(second))))
                    for first, second in construction.get("edges", [])
                    if parse_id(first) and parse_id(second)}
        report["candidates"][construction["id"]] = {
            "shape": [rows, columns],
            "occupancy": [[{
                "expected": (row, column) in valid,
                "density": round(cells[(rows, columns, row, column)]["density"], 5),
                "presence": round(cells[(rows, columns, row, column)]["presence"], 5),
            } for column in range(1, columns + 1)] for row in range(1, rows + 1)],
            "roads": [{"edge": pair, "expected": pair in expected, "score": round(score, 5)}
                      for (r, c, pair), score in roads.items() if (r, c) == (rows, columns)],
        }
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
