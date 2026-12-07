"""Visualize Canny-based node candidate extraction for a BlackFlow screenshot.

Diagnostic only: no labels, annotations, filenames-as-answers or prior results.
"""
from __future__ import annotations
import argparse
from pathlib import Path
import cv2
import numpy as np

MAP_ROI = (79, 95, 1022, 504)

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
        cw = round(h * target); left = max(0, (w - cw) // 2); image = image[:, left:left + cw]
    elif aspect < target:
        ch = round(w / target); top = min(max(0, h - ch), max(0, round((h - ch) * .72))); image = image[top:top + ch]
    return cv2.resize(image, (1280, 720), interpolation=cv2.INTER_AREA)

def title(image, text):
    out = image.copy(); cv2.rectangle(out, (0, 0), (out.shape[1], 30), (10, 10, 10), -1)
    cv2.putText(out, text, (10, 21), cv2.FONT_HERSHEY_SIMPLEX, .55, (245, 245, 245), 1, cv2.LINE_AA)
    return out

def main():
    ap = argparse.ArgumentParser(); ap.add_argument("image", type=Path); ap.add_argument("--output", type=Path, default=Path(__file__).resolve().parents[2] / "outputs")
    args = ap.parse_args(); args.output.mkdir(parents=True, exist_ok=True)
    game = normalize(decode(args.image)); x, y, w, h = MAP_ROI; roi = game[y:y+h, x:x+w]
    gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
    # Slight blur suppresses particle speckles while preserving icon/label edges.
    edges = cv2.Canny(cv2.GaussianBlur(gray, (3, 3), 0), 45, 125)
    lines = cv2.HoughLinesP(edges, 1, np.pi / 180, threshold=42, minLineLength=34, maxLineGap=8)
    line_mask = np.zeros_like(edges)
    if lines is not None:
        for line in lines[:, 0]:
            x1, y1, x2, y2 = map(int, line)
            length = np.hypot(x2-x1, y2-y1)
            angle = abs(np.degrees(np.arctan2(y2-y1, x2-x1)))
            # Roads are predominantly horizontal/vertical in the registered grid.
            if length >= 34 and (angle <= 12 or abs(angle - 90) <= 12):
                cv2.line(line_mask, (x1, y1), (x2, y2), 255, 5)
    no_roads = cv2.bitwise_and(edges, cv2.bitwise_not(line_mask))
    # Connect broken icon contours, then remove isolated single-pixel noise.
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    merged = cv2.morphologyEx(no_roads, cv2.MORPH_CLOSE, kernel, iterations=2)
    merged = cv2.dilate(merged, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)), iterations=1)
    num, labels, stats, centroids = cv2.connectedComponentsWithStats(merged, 8)
    candidates = []
    overlay = roi.copy()
    for i in range(1, num):
        bx, by, bw, bh, area = map(int, stats[i])
        if area < 45 or area > 6500 or bw < 8 or bh < 8 or bw > 150 or bh > 130:
            continue
        # Text and icon often touch; keep a broad candidate box for inspection.
        candidates.append({"x": bx, "y": by, "width": bw, "height": bh, "area": area, "center": [float(centroids[i][0]), float(centroids[i][1])]})
        cv2.rectangle(overlay, (bx, by), (bx+bw, by+bh), (0, 220, 80), 2)
        cv2.putText(overlay, str(len(candidates)), (bx, max(15, by-3)), cv2.FONT_HERSHEY_SIMPLEX, .45, (0, 255, 255), 1, cv2.LINE_AA)
    views = {
        "canny-map-roi": cv2.cvtColor(edges, cv2.COLOR_GRAY2BGR),
        "canny-line-mask": cv2.cvtColor(line_mask, cv2.COLOR_GRAY2BGR),
        "canny-without-roads": cv2.cvtColor(no_roads, cv2.COLOR_GRAY2BGR),
        "canny-node-components": overlay,
    }
    for name, view in views.items(): cv2.imwrite(str(args.output / f"3j8-{name}.png"), title(view, name))
    result = {"algorithm": "Canny + probabilistic Hough horizontal/vertical road suppression + morphology + connected components", "mapRoi": list(MAP_ROI), "edgePixels": int(np.count_nonzero(edges)), "linePixels": int(np.count_nonzero(line_mask)), "candidateCount": len(candidates), "candidates": candidates}
    (args.output / "3j8-canny-node-candidates.json").write_text(__import__('json').dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print({"candidateCount": len(candidates), "outputs": [str(args.output / f"3j8-{name}.png") for name in views]})

if __name__ == "__main__": main()
