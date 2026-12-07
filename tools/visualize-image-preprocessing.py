"""Generate side-by-side traditional-CV preprocessing views for a BlackFlow frame.

This is a diagnostics-only tool. It never reads annotations, filenames as labels,
localStorage, history, or recognition results. The input path is used solely to
decode pixels. Outputs are written to the requested output directory.
"""
from __future__ import annotations

import argparse
from pathlib import Path
import cv2
import numpy as np


def decode(path: Path) -> np.ndarray:
    image = cv2.imdecode(np.frombuffer(path.read_bytes(), np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        raise ValueError(f"cannot decode image: {path}")
    return image


def normalize(image: np.ndarray) -> np.ndarray:
    h, w = image.shape[:2]
    target = 1280 / 720
    aspect = w / max(1, h)
    if aspect > target:
        crop_w = round(h * target)
        left = max(0, (w - crop_w) // 2)
        image = image[:, left:left + crop_w]
    elif aspect < target:
        crop_h = round(w / target)
        top = min(max(0, h - crop_h), max(0, round((h - crop_h) * .72)))
        image = image[top:top + crop_h]
    return cv2.resize(image, (1280, 720), interpolation=cv2.INTER_AREA)


def unit8(array: np.ndarray) -> np.ndarray:
    array = np.nan_to_num(array).astype(np.float32)
    lo, hi = np.percentile(array, (1, 99))
    if hi <= lo:
        lo, hi = float(array.min()), float(array.max())
    if hi <= lo:
        return np.zeros(array.shape, np.uint8)
    return np.clip((array - lo) * 255.0 / (hi - lo), 0, 255).astype(np.uint8)


def colorize(gray: np.ndarray, cmap=cv2.COLORMAP_TURBO) -> np.ndarray:
    return cv2.applyColorMap(gray, cmap)


def label(image: np.ndarray, text: str) -> np.ndarray:
    out = image.copy()
    cv2.rectangle(out, (0, 0), (out.shape[1], 28), (12, 12, 12), -1)
    cv2.putText(out, text, (10, 20), cv2.FONT_HERSHEY_SIMPLEX, .52, (245, 245, 245), 1, cv2.LINE_AA)
    return out


def make_views(game: np.ndarray):
    gray = cv2.cvtColor(game, cv2.COLOR_BGR2GRAY)
    lab = cv2.cvtColor(game, cv2.COLOR_BGR2LAB)
    hsv = cv2.cvtColor(game, cv2.COLOR_BGR2HSV)
    clahe = cv2.createCLAHE(clipLimit=2.5, tileGridSize=(8, 8)).apply(gray)
    smooth = cv2.GaussianBlur(gray, (0, 0), 13)
    illumination = cv2.divide(gray, np.maximum(smooth, 1), scale=128)
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    magnitude = cv2.magnitude(gx, gy)
    direction = cv2.phase(gx, gy, angleInDegrees=True)
    canny = cv2.Canny(gray, 50, 130)
    laplace = cv2.Laplacian(gray, cv2.CV_32F, ksize=3)
    blackhat = cv2.morphologyEx(gray, cv2.MORPH_BLACKHAT, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15)))
    tophat = cv2.morphologyEx(gray, cv2.MORPH_TOPHAT, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15)))
    local_bg = cv2.morphologyEx(gray, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (31, 31)))
    bg_diff = cv2.subtract(gray, local_bg)
    adaptive = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, 31, 5)
    sat = hsv[:, :, 1]
    value = hsv[:, :, 2]
    chroma_a = lab[:, :, 1]
    chroma_b = lab[:, :, 2]
    dog = cv2.GaussianBlur(gray, (0, 0), 1.2).astype(np.float32) - cv2.GaussianBlur(gray, (0, 0), 4.0).astype(np.float32)

    return {
        "original": game,
        "gray": cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR),
        "clahe": cv2.cvtColor(clahe, cv2.COLOR_GRAY2BGR),
        "illumination_corrected": cv2.cvtColor(unit8(illumination), cv2.COLOR_GRAY2BGR),
        "sobel_magnitude": colorize(unit8(magnitude)),
        "sobel_direction": colorize((direction / 360 * 255).astype(np.uint8), cv2.COLORMAP_HSV),
        "canny": cv2.cvtColor(canny, cv2.COLOR_GRAY2BGR),
        "laplacian": colorize(unit8(np.abs(laplace)), cv2.COLORMAP_INFERNO),
        "blackhat": colorize(unit8(blackhat), cv2.COLORMAP_MAGMA),
        "tophat": colorize(unit8(tophat), cv2.COLORMAP_VIRIDIS),
        "local_background_difference": colorize(unit8(bg_diff), cv2.COLORMAP_TURBO),
        "dog": colorize(unit8(dog), cv2.COLORMAP_COOL),
        "adaptive_threshold": cv2.cvtColor(adaptive, cv2.COLOR_GRAY2BGR),
        "hsv_saturation": colorize(sat, cv2.COLORMAP_TURBO),
        "hsv_value": colorize(value, cv2.COLORMAP_TURBO),
        "lab_chroma_a": colorize(chroma_a, cv2.COLORMAP_COOL),
        "lab_chroma_b": colorize(chroma_b, cv2.COLORMAP_OCEAN),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("image", type=Path)
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parents[2] / "outputs")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    game = normalize(decode(args.image))
    views = make_views(game)
    saved = []
    for name, view in views.items():
        path = args.output / f"3j8-preprocess-{name}.png"
        cv2.imwrite(str(path), label(view, name))
        saved.append(path)

    thumb_w, thumb_h = 320, 180
    tiles = [cv2.resize(label(view, name), (thumb_w, thumb_h), interpolation=cv2.INTER_AREA) for name, view in views.items()]
    cols = 4
    rows = (len(tiles) + cols - 1) // cols
    montage = np.zeros((rows * thumb_h, cols * thumb_w, 3), np.uint8)
    for i, tile in enumerate(tiles):
        montage[(i // cols) * thumb_h:(i // cols + 1) * thumb_h, (i % cols) * thumb_w:(i % cols + 1) * thumb_w] = tile
    montage_path = args.output / "3j8-preprocess-montage.png"
    cv2.imwrite(str(montage_path), montage)
    print({"montage": str(montage_path), "views": len(saved), "output": str(args.output)})


if __name__ == "__main__":
    main()
