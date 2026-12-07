"""Visualize Canny applied independently to fixed-grid node crops.

Diagnostic only. It does not classify nodes, read annotations, or alter the
runtime recognizer. The default sample is the supplied 3j_8 screenshot.
"""
from __future__ import annotations
import argparse
import json
from pathlib import Path
import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
MAP_ROI = (79, 95, 1022, 504)
SEED_3J = (337.5, 144.0, 100.75, 101.0)

def load_construction(construction_id):
    """Load valid cells from the project catalog, not sample annotations."""
    catalog = json.loads((ROOT / "config" / "map-constructions.json").read_text(encoding="utf-8"))
    for construction in catalog["constructions"]:
        if construction["id"] == construction_id:
            return construction
    raise ValueError(f"construction {construction_id!r} is not registered")

def decode(path: Path):
    image = cv2.imdecode(np.frombuffer(path.read_bytes(), np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        raise ValueError(f"cannot decode {path}")
    return image

def normalize(image):
    h, w = image.shape[:2]
    target = 1280 / 720
    aspect = w / max(1, h)
    if aspect > target:
        cw = round(h * target)
        left = max(0, (w - cw) // 2)
        image = image[:, left:left + cw]
    elif aspect < target:
        ch = round(w / target)
        top = min(max(0, h - ch), max(0, round((h - ch) * .72)))
        image = image[top:top + ch]
    return cv2.resize(image, (1280, 720), interpolation=cv2.INTER_AREA)

def node_center(row, col, seed=SEED_3J):
    ox, oy, sx, sy = seed
    return int(round(ox + (col - 1) * sx)), int(round(oy + (row - 1) * sy))

def header(image, text):
    out = image.copy()
    cv2.rectangle(out, (0, 0), (out.shape[1], 28), (12, 12, 12), -1)
    cv2.putText(out, text, (8, 20), cv2.FONT_HERSHEY_SIMPLEX, .52, (245, 245, 245), 1, cv2.LINE_AA)
    return out

def make_contact_sheet(pairs, tile=132, columns=6):
    rows = (len(pairs) + columns - 1) // columns
    sheet = np.zeros((rows * tile, columns * tile, 3), np.uint8)
    for index, (label, raw, edge) in enumerate(pairs):
        x = (index % columns) * tile
        y = (index // columns) * tile
        raw = cv2.resize(raw, (tile // 2, tile // 2), interpolation=cv2.INTER_AREA)
        edge = cv2.resize(edge, (tile // 2, tile // 2), interpolation=cv2.INTER_NEAREST)
        sheet[y:y + tile // 2, x:x + tile // 2] = raw
        sheet[y:y + tile // 2, x + tile // 2:x + tile] = cv2.cvtColor(edge, cv2.COLOR_GRAY2BGR)
        cv2.putText(sheet, label, (x + 3, y + tile // 2 + 17), cv2.FONT_HERSHEY_SIMPLEX, .35, (255, 255, 255), 1, cv2.LINE_AA)
        # Keep the contact sheet labels ASCII so OpenCV's built-in font does
        # not render replacement glyphs on systems without a CJK font.
        cv2.putText(sheet, "raw | Canny", (x + 3, y + tile // 2 + 34), cv2.FONT_HERSHEY_SIMPLEX, .28, (180, 220, 255), 1, cv2.LINE_AA)
    return sheet

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("image", type=Path, nargs="?", default=ROOT.parent / "示例" / "3j_8.png")
    ap.add_argument("--output", type=Path, default=ROOT.parent / "outputs")
    ap.add_argument("--construction", default="3j", help="registered construction id")
    ap.add_argument("--radius", type=int, default=38, help="half-size of each node crop")
    args = ap.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    construction = load_construction(args.construction)
    if (construction["rows"], construction["columns"]) != (5, 7):
        raise ValueError("this diagnostic currently supports the 5x7 grid used by 3j")
    valid_cells = sorted((node["row"], node["column"]) for node in construction["nodes"])
    image = normalize(decode(args.image))
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    overview = image.copy()
    pairs = []
    stats = []
    for row, col in valid_cells:
        cx, cy = node_center(row, col)
        r = args.radius
        x0, y0 = max(0, cx - r), max(0, cy - r)
        x1, y1 = min(image.shape[1], cx + r), min(image.shape[0], cy + r)
        crop = image[y0:y1, x0:x1]
        crop_gray = gray[y0:y1, x0:x1]
        crop_edge = cv2.Canny(cv2.GaussianBlur(crop_gray, (3, 3), 0), 45, 125)
        # A green rectangle shows the exact crop sent to this independent
        # node Canny pass; red pixels show the resulting edge map on the map.
        cv2.rectangle(overview, (x0, y0), (x1, y1), (0, 210, 70), 2)
        edge_region = overview[y0:y1, x0:x1]
        edge_region[crop_edge > 0] = (0, 0, 255)
        cv2.putText(overview, f"{row},{col}", (x0, max(14, y0 - 3)), cv2.FONT_HERSHEY_SIMPLEX, .34, (255, 255, 255), 1, cv2.LINE_AA)
        pairs.append((f"{row},{col}", crop, crop_edge))
        stats.append({"row": row, "column": col, "center": [cx, cy], "edgePixels": int(np.count_nonzero(crop_edge)), "crop": [x0, y0, x1 - x0, y1 - y0]})
    map_roi = image[MAP_ROI[1]:MAP_ROI[1] + MAP_ROI[3], MAP_ROI[0]:MAP_ROI[0] + MAP_ROI[2]]
    map_edges = cv2.Canny(cv2.GaussianBlur(cv2.cvtColor(map_roi, cv2.COLOR_BGR2GRAY), (3, 3), 0), 45, 125)
    stem = args.image.stem.replace("_", "")
    outputs = {
        f"{stem}-node-canny-overview.png": header(overview, f"{args.image.stem} fixed-grid node crops: green=ROI, red=Canny edges"),
        f"{stem}-node-canny-contact-sheet.png": header(make_contact_sheet(pairs), f"{args.image.stem} per-node crop: left=original, right=Canny"),
        f"{stem}-node-canny-map-only.png": header(cv2.cvtColor(map_edges, cv2.COLOR_GRAY2BGR), f"{args.image.stem} map ROI Canny only"),
    }
    for name, view in outputs.items():
        cv2.imwrite(str(args.output / name), view)
    result = {"algorithm": "fixed-grid 76x76 crop + GaussianBlur(3x3) + Canny(45,125)", "image": str(args.image), "construction": args.construction, "nodeCount": len(stats), "radius": args.radius, "nodes": stats}
    summary_path = args.output / f"{stem}-node-canny.json"
    summary_path.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf8")
    print(json.dumps({"outputs": [str(args.output / name) for name in outputs], "summary": str(summary_path), "nodeCount": len(stats)}, ensure_ascii=False, indent=2))

if __name__ == "__main__":
    main()
