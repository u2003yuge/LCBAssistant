"""Render Canny diagnostics for every node_color template.

Diagnostic only. It reads template pixels, not screenshots, annotations,
sample names, or recognition history. RGB-content edges and alpha-silhouette
edges are separated so transparent PNG boundaries remain interpretable.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np


ROOT = Path(__file__).resolve().parents[1]


def decode_rgba(path: Path) -> np.ndarray:
    image = cv2.imdecode(np.frombuffer(path.read_bytes(), np.uint8), cv2.IMREAD_UNCHANGED)
    if image is None:
        raise ValueError(f"cannot decode {path}")
    if image.ndim == 2:
        image = cv2.cvtColor(image, cv2.COLOR_GRAY2BGRA)
    elif image.shape[2] == 3:
        image = cv2.cvtColor(image, cv2.COLOR_BGR2BGRA)
    return image


def alpha_bounds(alpha: np.ndarray, threshold: int = 4) -> tuple[int, int, int, int]:
    ys, xs = np.where(alpha > threshold)
    if len(xs) == 0:
        return 0, 0, alpha.shape[1], alpha.shape[0]
    pad = 4
    return (
        max(0, int(xs.min()) - pad),
        max(0, int(ys.min()) - pad),
        min(alpha.shape[1], int(xs.max()) + pad + 1),
        min(alpha.shape[0], int(ys.max()) + pad + 1),
    )


def checkerboard(height: int, width: int, block: int = 10) -> np.ndarray:
    yy, xx = np.indices((height, width))
    cells = ((xx // block) + (yy // block)) & 1
    values = np.where(cells[..., None] == 0, 44, 68).astype(np.uint8)
    return np.repeat(values, 3, axis=2)


def composite_on_checker(rgba: np.ndarray) -> np.ndarray:
    bgr = rgba[:, :, :3].astype(np.float32)
    alpha = rgba[:, :, 3:4].astype(np.float32) / 255.0
    base = checkerboard(rgba.shape[0], rgba.shape[1]).astype(np.float32)
    return np.clip(bgr * alpha + base * (1.0 - alpha), 0, 255).astype(np.uint8)


def fit_panel(image: np.ndarray, size: int, nearest: bool = False) -> np.ndarray:
    if image.ndim == 2:
        image = cv2.cvtColor(image, cv2.COLOR_GRAY2BGR)
    h, w = image.shape[:2]
    scale = min(size / max(1, w), size / max(1, h))
    interpolation = cv2.INTER_NEAREST if nearest else (cv2.INTER_AREA if scale < 1 else cv2.INTER_CUBIC)
    resized = cv2.resize(image, (max(1, round(w * scale)), max(1, round(h * scale))), interpolation=interpolation)
    panel = np.zeros((size, size, 3), np.uint8)
    x = (size - resized.shape[1]) // 2
    y = (size - resized.shape[0]) // 2
    panel[y:y + resized.shape[0], x:x + resized.shape[1]] = resized
    return panel


def process(path: Path, low: int, high: int) -> dict:
    rgba = decode_rgba(path)
    alpha = rgba[:, :, 3]
    x0, y0, x1, y1 = alpha_bounds(alpha)
    crop = rgba[y0:y1, x0:x1]
    crop_alpha = crop[:, :, 3]

    # Zero transparent RGB before edge extraction. Hidden PNG RGB values must
    # not create keypoints or edges that do not exist in the rendered icon.
    visible_bgr = crop[:, :, :3].copy()
    visible_bgr[crop_alpha <= 4] = 0
    gray = cv2.cvtColor(visible_bgr, cv2.COLOR_BGR2GRAY)
    rgb_edges = cv2.Canny(cv2.GaussianBlur(gray, (3, 3), 0), low, high)
    alpha_edges = cv2.Canny(cv2.GaussianBlur(crop_alpha, (3, 3), 0), low, high)

    return {
        "name": path.name,
        "rgba": crop,
        "source": composite_on_checker(crop),
        "rgbEdges": rgb_edges,
        "alphaEdges": alpha_edges,
        "sourceSize": [int(rgba.shape[1]), int(rgba.shape[0])],
        "crop": [x0, y0, x1 - x0, y1 - y0],
        "visiblePixels": int(np.count_nonzero(crop_alpha > 4)),
        "rgbEdgePixels": int(np.count_nonzero(rgb_edges)),
        "alphaEdgePixels": int(np.count_nonzero(alpha_edges)),
    }


def render_overview(records: list[dict], panel: int = 92, columns: int = 4) -> np.ndarray:
    gap = 8
    label_height = 38
    cell_w = panel * 3 + gap * 4
    cell_h = panel + label_height + gap * 2
    rows = (len(records) + columns - 1) // columns
    sheet = np.full((rows * cell_h + 34, columns * cell_w, 3), 15, np.uint8)
    cv2.putText(sheet, "node_color: source | RGB Canny | alpha contour", (10, 23),
                cv2.FONT_HERSHEY_SIMPLEX, .58, (245, 245, 245), 1, cv2.LINE_AA)

    for index, record in enumerate(records):
        cell_x = (index % columns) * cell_w
        cell_y = 34 + (index // columns) * cell_h
        panels = (
            fit_panel(record["source"], panel),
            fit_panel(record["rgbEdges"], panel, nearest=True),
            fit_panel(record["alphaEdges"], panel, nearest=True),
        )
        for panel_index, view in enumerate(panels):
            x = cell_x + gap + panel_index * (panel + gap)
            sheet[cell_y:cell_y + panel, x:x + panel] = view
        short_name = record["name"] if len(record["name"]) <= 37 else record["name"][:34] + "..."
        cv2.putText(sheet, short_name, (cell_x + gap, cell_y + panel + 16),
                    cv2.FONT_HERSHEY_SIMPLEX, .34, (235, 235, 235), 1, cv2.LINE_AA)
        counts = f"RGB edges {record['rgbEdgePixels']} | alpha {record['alphaEdgePixels']}"
        cv2.putText(sheet, counts, (cell_x + gap, cell_y + panel + 31),
                    cv2.FONT_HERSHEY_SIMPLEX, .30, (170, 215, 255), 1, cv2.LINE_AA)
    return sheet


def render_canny_only(records: list[dict], panel: int = 144, columns: int = 6) -> np.ndarray:
    gap = 10
    label_height = 38
    cell_w = panel + gap * 2
    cell_h = panel + label_height + gap
    rows = (len(records) + columns - 1) // columns
    sheet = np.full((rows * cell_h + 34, columns * cell_w, 3), 10, np.uint8)
    cv2.putText(sheet, "node_color visible RGB Canny only", (10, 23),
                cv2.FONT_HERSHEY_SIMPLEX, .58, (245, 245, 245), 1, cv2.LINE_AA)
    for index, record in enumerate(records):
        cell_x = (index % columns) * cell_w
        cell_y = 34 + (index // columns) * cell_h
        view = fit_panel(record["rgbEdges"], panel, nearest=True)
        sheet[cell_y:cell_y + panel, cell_x + gap:cell_x + gap + panel] = view
        short_name = record["name"].removeprefix("icon_").removesuffix(".png")
        if len(short_name) > 23:
            short_name = short_name[:20] + "..."
        cv2.putText(sheet, short_name, (cell_x + gap, cell_y + panel + 17),
                    cv2.FONT_HERSHEY_SIMPLEX, .34, (235, 235, 235), 1, cv2.LINE_AA)
        cv2.putText(sheet, f"edge pixels: {record['rgbEdgePixels']}",
                    (cell_x + gap, cell_y + panel + 32), cv2.FONT_HERSHEY_SIMPLEX,
                    .30, (170, 215, 255), 1, cv2.LINE_AA)
    return sheet


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", type=Path, default=ROOT / "assets" / "nodes" / "node_color")
    parser.add_argument("--output", type=Path, default=ROOT.parent / "outputs")
    parser.add_argument("--low", type=int, default=45)
    parser.add_argument("--high", type=int, default=125)
    args = parser.parse_args()

    paths = sorted(args.input.glob("*.png"), key=lambda path: path.name.lower())
    if not paths:
        raise ValueError(f"no PNG templates found in {args.input}")
    args.output.mkdir(parents=True, exist_ok=True)

    records = [process(path, args.low, args.high) for path in paths]
    overview_path = args.output / "node-color-canny-overview.png"
    canny_path = args.output / "node-color-canny-only.png"
    json_path = args.output / "node-color-canny-results.json"
    cv2.imwrite(str(overview_path), render_overview(records))
    cv2.imwrite(str(canny_path), render_canny_only(records))

    serializable = [{key: value for key, value in record.items() if key not in {"rgba", "source", "rgbEdges", "alphaEdges"}}
                    for record in records]
    result = {
        "algorithm": f"alpha crop + hidden RGB zeroing + GaussianBlur(3x3) + Canny({args.low},{args.high})",
        "templateCount": len(records),
        "input": str(args.input),
        "templates": serializable,
    }
    json_path.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({
        "templateCount": len(records),
        "overview": str(overview_path),
        "cannyOnly": str(canny_path),
        "summary": str(json_path),
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
