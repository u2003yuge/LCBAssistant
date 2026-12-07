"""Measure the frozen PaddleOCR sidecar over its real JSONL stdin/stdout pipe.

This benchmark deliberately keeps inference pixel-only: the image path is used
only to load bytes.  No filename, annotation, cache from a previous process, or
historical prediction is consulted.  Annotation scoring, when requested, must
therefore happen after all responses have been received by a separate evaluator.
"""
from __future__ import annotations

import argparse
import base64
import json
import statistics
import subprocess
import sys
import time
from pathlib import Path

import cv2
import numpy as np


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


def percentile(values: list[float], fraction: float) -> float:
    values = sorted(values)
    if not values:
        return 0.0
    return values[min(len(values) - 1, round((len(values) - 1) * fraction))]


def summary(values: list[float]) -> dict[str, float]:
    return {
        "meanMs": round(statistics.mean(values), 2) if values else 0.0,
        "p50Ms": round(percentile(values, 0.50), 2),
        "p95Ms": round(percentile(values, 0.95), 2),
        "minMs": round(min(values), 2) if values else 0.0,
        "maxMs": round(max(values), 2) if values else 0.0,
    }


def load_catalog() -> tuple[list[dict], list[str], list[dict]]:
    catalog = json.loads((ROOT / "config" / "map-constructions.json").read_text(encoding="utf-8"))
    node_config = json.loads((ROOT / "config" / "node-recognition.json").read_text(encoding="utf-8"))
    lexicon = sorted({item["displayName"] for item in node_config["templates"]
                      if item.get("semanticType") != "empty"})
    manifest = json.loads((ROOT / "config" / "assets.json").read_text(encoding="utf-8"))
    players = []
    for key, asset in manifest.get("recognition", {}).get("player", {}).items():
        path = asset.get("path")
        if path:
            clean = str(path).replace("assets/", "").replace("assets\\", "")
            players.append({"id": f"player-{key}",
                            "assetKey": f"player{key[:1].upper()}{key[1:]}",
                            "path": f"assets/{clean}"})
    return catalog["constructions"], lexicon, players


def make_request(image_b64: str, catalog: list[dict], lexicon: list[str],
                 players: list[dict], *, cache_key: str | None,
                 reuse: bool, request_id: int,
                 normalize_frame: bool, mime: str = "image/png") -> dict:
    request = {
        "requestId": request_id,
        "imageDataUrl": f"data:{mime};base64,{image_b64}",
        "normalizeFrame": normalize_frame,
        "recognizeConstruction": True,
        "autoNodeSemantics": True,
        "constructionCatalog": catalog,
        "nodeLexicon": lexicon,
        "batchMaxWidth": 96,
        "playerTemplates": players,
        # Match app.js: the unified OCR request performs an independent,
        # fixed-grid player-marker scan so this benchmark includes its cost.
        "autoPlayerGrid": True,
        "regions": [{"id": "actionPoints", "withoutDet": True, "digitOnly": True,
                      "roi": {"x": 1152, "y": 114, "width": 58, "height": 82}}],
    }
    if cache_key:
        request.update({"reuseStaticRecognition": reuse, "staticCacheKey": cache_key})
    return request


def send(process: subprocess.Popen, request: dict) -> tuple[dict, float, int]:
    payload = (json.dumps(request, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
    started = time.perf_counter()
    assert process.stdin is not None and process.stdout is not None
    process.stdin.write(payload)
    process.stdin.flush()
    line = process.stdout.readline()
    elapsed = (time.perf_counter() - started) * 1000.0
    if not line:
        stderr = process.stderr.read().decode("utf-8", errors="replace") if process.stderr else ""
        raise RuntimeError(f"sidecar closed stdout (exit={process.poll()}): {stderr[-2000:]}")
    try:
        response = json.loads(line.decode("utf-8"))
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"invalid sidecar JSON: {line[:500]!r}") from exc
    return response, elapsed, len(payload)


def run_mode(process: subprocess.Popen, image_b64: str, catalog: list[dict],
             lexicon: list[str], players: list[dict], mode: str, runs: int,
             start_id: int, normalize_frame: bool, mime: str) -> dict:
    cache_key = f"ipc-benchmark-{mode}"
    # First request is intentionally excluded from hot-state summaries. It
    # populates ONNX sessions and, for static mode, the map cache.
    warm_request = make_request(image_b64, catalog, lexicon, players,
                                cache_key=cache_key if mode == "static" else None,
                                reuse=mode == "static", request_id=start_id,
                                normalize_frame=normalize_frame, mime=mime)
    warm, warm_wall, warm_bytes = send(process, warm_request)
    wall, native, sizes, cache_hits, available = [], [], [], [], []
    for index in range(runs):
        request = make_request(image_b64, catalog, lexicon, players,
                               cache_key=cache_key if mode == "static" else None,
                               reuse=mode == "static", request_id=start_id + index + 1,
                               normalize_frame=normalize_frame, mime=mime)
        response, wall_ms, size = send(process, request)
        wall.append(wall_ms)
        native.append(float(response.get("elapsedMs", 0.0)))
        sizes.append(size)
        cache_hits.append(bool(response.get("staticCache", {}).get("hit")))
        available.append(response.get("available") is True)
    return {
        "mode": mode,
        "runs": runs,
        "warmup": {"wallMs": round(warm_wall, 2),
                    "recognizerMs": round(float(warm.get("elapsedMs", 0.0)), 2),
                    "requestBytes": warm_bytes,
                    "construction": warm.get("autoConstructionId")},
        "wallClock": summary(wall),
        "recognizerReported": summary(native),
        "requestBytes": {"mean": round(statistics.mean(sizes), 1) if sizes else 0,
                          "min": min(sizes) if sizes else 0,
                          "max": max(sizes) if sizes else 0},
        "cacheHitRate": round(sum(cache_hits) / max(1, len(cache_hits)), 4),
        "responsesAvailable": bool(warm.get("available") is True and all(available)),
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("image", type=Path, nargs="?", default=ROOT.parent / "示例" / "3j_8.png")
    parser.add_argument("--binary", type=Path,
                        default=ROOT / "desktop" / "bin" / "lcb-paddleocr-recognizer" /
                        "lcb-paddleocr-recognizer.exe")
    parser.add_argument("--runs", type=int, default=5)
    parser.add_argument("--static-runs", type=int, default=10)
    parser.add_argument("--normalized-input", action="store_true",
                        help="normalize to 1280x720 before encoding, matching the Electron renderer")
    parser.add_argument("--codec", choices=("png", "webp-lossless", "webp-q100", "webp-q95", "jpeg-q95"),
                        default="png", help="transport encoding for normalized frames")
    parser.add_argument("--output", type=Path,
                        default=ROOT.parent / "outputs" / "paddleocr-sidecar-ipc.json")
    args = parser.parse_args()
    if not args.image.is_file():
        raise SystemExit(f"image not found: {args.image}")
    if not args.binary.is_file():
        raise SystemExit(f"sidecar not found: {args.binary}")
    image_bytes = args.image.read_bytes()
    if args.normalized_input:
        source = cv2.imdecode(np.frombuffer(image_bytes, dtype=np.uint8), cv2.IMREAD_COLOR)
        if source is None:
            raise SystemExit("unable to decode input image")
        # Reuse the production normalizer, but do this before any request is
        # sent so the benchmark still measures the sidecar pipe itself.
        from recognition.native.paddleocr_recognizer import normalize_input_frame
        normalized, _ = normalize_input_frame(source)
        codec_options = {
            "png": (".png", [], "image/png"),
            "webp-lossless": (".webp", [cv2.IMWRITE_WEBP_QUALITY, 101], "image/webp"),
            "webp-q100": (".webp", [cv2.IMWRITE_WEBP_QUALITY, 100], "image/webp"),
            "webp-q95": (".webp", [cv2.IMWRITE_WEBP_QUALITY, 95], "image/webp"),
            "jpeg-q95": (".jpg", [cv2.IMWRITE_JPEG_QUALITY, 95], "image/jpeg"),
        }
        extension, parameters, mime = codec_options[args.codec]
        ok, encoded = cv2.imencode(extension, normalized, parameters)
        if not ok:
            raise SystemExit("unable to encode normalized image")
        image_bytes = encoded.tobytes()
    else:
        mime = "image/png"
    image_b64 = base64.b64encode(image_bytes).decode("ascii")
    catalog, lexicon, players = load_catalog()
    process = subprocess.Popen([str(args.binary)], stdin=subprocess.PIPE,
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        full = run_mode(process, image_b64, catalog, lexicon, players,
                        "full", max(1, args.runs), 1, not args.normalized_input, mime)
        static = run_mode(process, image_b64, catalog, lexicon, players,
                           "static", max(1, args.static_runs), args.runs + 2,
                           not args.normalized_input, mime)
    finally:
        if process.stdin:
            process.stdin.close()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
    result = {"image": str(args.image), "binary": str(args.binary),
              "normalizedInput": bool(args.normalized_input),
              "transportCodec": args.codec if args.normalized_input else "source",
              "full": full, "static": static,
              "notes": ["wallClock includes JSON serialization, pipe and response decode",
                        "recognizerReported is sidecar elapsedMs only",
                        "does not include Electron desktopCapturer or renderer"]}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
