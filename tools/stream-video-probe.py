"""Stream-like Blackflow map detection and segment extraction.

The decoder only retains the current frame.  A cheap 320x180 visual gate runs
at the requested cadence; the native Canny/MAA recognizer is invoked only for
plausible frames.  Labels, filenames and dataset annotations are never inputs.
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import statistics
import subprocess
import sys
import time
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

# Keep the offline probe polite when it runs beside a game or broadcaster.
os.environ.setdefault("LCB_CV_THREADS", "2")
os.environ.setdefault("LCB_OCR_THREADS", "4")
os.environ.setdefault("LCB_SOURCE_LABEL_REVIEW", "compact")


def percentile(values: list[float], fraction: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    return float(ordered[min(len(ordered) - 1, round((len(ordered) - 1) * fraction))])


def timing(values: list[float]) -> dict:
    return {
        "meanMs": round(statistics.fmean(values), 3) if values else 0.0,
        "p50Ms": round(percentile(values, .5), 3),
        "p95Ms": round(percentile(values, .95), 3),
    }


def normalize_game_content(frame: np.ndarray, crop: tuple[float, float, float, float]) -> np.ndarray:
    """Crop the embedded game view by ratios, then restore its native 16:9 geometry."""
    height, width = frame.shape[:2]
    left, top, right, bottom = crop
    x1, y1 = round(width * left), round(height * top)
    x2, y2 = round(width * right), round(height * bottom)
    if x2 - x1 < 160 or y2 - y1 < 90:
        raise ValueError("content crop is too small")
    return cv2.resize(frame[y1:y2, x1:x2], (1280, 720), interpolation=cv2.INTER_AREA)


def cheap_map_features(frame: np.ndarray) -> dict:
    """Return a high-recall, low-resolution map-likeness score.

    This is intentionally not a recognizer.  It only rejects obvious battle,
    menu and commentary frames before the authoritative native pipeline.
    """
    small = cv2.resize(frame, (320, 180), interpolation=cv2.INTER_AREA)
    core = small[22:148, 22:292]
    gray = cv2.cvtColor(core, cv2.COLOR_BGR2GRAY)
    hsv = cv2.cvtColor(core, cv2.COLOR_BGR2HSV)
    edges = cv2.Canny(cv2.GaussianBlur(gray, (3, 3), 0), 45, 125)

    # Blackflow nodes form compact luminous islands over a dark map.  Closing
    # joins icon fragments but leaves large battle scenery out of the count.
    coloured = ((hsv[..., 1] > 55) & (hsv[..., 2] > 72)).astype(np.uint8) * 255
    coloured = cv2.morphologyEx(coloured, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    count, _, stats, centers = cv2.connectedComponentsWithStats(coloured, 8)
    islands = []
    for index in range(1, count):
        x, y, width, height, area = map(int, stats[index])
        if 8 <= area <= 420 and 3 <= width <= 34 and 3 <= height <= 28:
            islands.append((float(centers[index][0]), float(centers[index][1]), area))

    # Node captions create many short horizontal strokes immediately below
    # icons.  The black-hat response is robust to global brightness changes.
    blackhat = cv2.morphologyEx(gray, cv2.MORPH_BLACKHAT, np.ones((13, 3), np.uint8))
    _, ink = cv2.threshold(blackhat, 20, 255, cv2.THRESH_BINARY)
    ink = cv2.morphologyEx(ink, cv2.MORPH_CLOSE, np.ones((5, 1), np.uint8))
    label_count = 0
    for contour in cv2.findContours(ink, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0]:
        x, y, width, height = cv2.boundingRect(contour)
        if 4 <= width <= 42 and 1 <= height <= 8 and 4 <= y <= gray.shape[0] - 3:
            label_count += 1

    # Repeated row/column positions distinguish a map lattice from arbitrary
    # colourful scenery. Quantisation is deliberately broad at gate scale.
    xs = Counter(round(x / 10) for x, _, _ in islands)
    ys = Counter(round(y / 8) for _, y, _ in islands)
    aligned = sum(value for value in xs.values() if value >= 2) + sum(value for value in ys.values() if value >= 3)
    edge_fraction = float(np.mean(edges > 0))
    dark_fraction = float(np.mean(gray < 70))
    island_score = np.clip((len(islands) - 3) / 13, 0, 1)
    label_score = np.clip((label_count - 5) / 28, 0, 1)
    lattice_score = np.clip((aligned - 3) / 18, 0, 1)
    darkness_score = np.clip(1 - abs(dark_fraction - .56) / .48, 0, 1)
    edge_score = np.clip(1 - abs(edge_fraction - .12) / .12, 0, 1)
    score = float(.30 * island_score + .24 * label_score + .25 * lattice_score
                  + .11 * darkness_score + .10 * edge_score)
    # Reuse the production empty-node lattice detector as a proposal stage.
    # It is still cheap compared with OCR and sharply reduces arbitrary scene
    # matches. A proposal alone is never enough to declare a map present.
    from recognition.native.canny_construction_recognizer import registration_anchors, lattice_models
    anchors = registration_anchors(frame)
    model_count = len(lattice_models(anchors, frame.shape))
    return {
        "score": round(score, 4), "islands": len(islands), "labelBands": label_count,
        "alignedEvidence": aligned, "edgeFraction": round(edge_fraction, 5),
        "darkFraction": round(dark_fraction, 5), "anchorCount": len(anchors),
        "latticeModelCount": model_count,
    }


def load_native_request_assets() -> tuple[list, list[str]]:
    catalog = json.loads((ROOT / "config" / "map-constructions.json").read_text(encoding="utf-8"))
    if isinstance(catalog, dict):
        catalog = catalog.get("constructions", catalog.get("templates", []))
    definitions = json.loads((ROOT / "config" / "node-recognition.json").read_text(encoding="utf-8"))
    lexicon = []
    for item in definitions.get("templates", []):
        lexicon.extend([item.get("displayName", ""), *item.get("aliases", [])])
    return catalog, list(dict.fromkeys(value for value in lexicon if value))


def native_map_evidence(frame: np.ndarray, stream_key: str, catalog: list, lexicon: list[str]) -> dict:
    from recognition.native import paddleocr_recognizer as native

    ok, encoded = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 92])
    if not ok:
        raise RuntimeError("failed to encode recognition frame")
    request = {
        "imageDataUrl": base64.b64encode(encoded).decode("ascii"),
        "normalizeFrame": False,
        "recognizeConstruction": True,
        "autoNodeSemantics": True,
        "recognizeBosses": True,
        "recognizeNodeMarkers": True,
        "recognizeCore": True,
        "nodeIconMode": "fuse",
        "nodeIconSchedule": "primary",
        "constructionCatalog": catalog,
        "nodeLexicon": lexicon,
        "batchMaxWidth": 96,
        "reuseStaticRecognition": True,
        "staticCacheKey": stream_key,
        "staticCacheMaxHits": 30,
        "regions": [{"id": "actionPoints", "withoutDet": True, "digitOnly": True,
                     "roi": {"x": 1152, "y": 114, "width": 58, "height": 82}}],
    }
    result = native.process(request)
    candidates = result.get("constructionRanking", {}).get("candidates", [])
    candidate = candidates[0] if candidates else {}
    nodes = [item for item in result.get("results", []) if str(item.get("id", "")).startswith("node:")]
    meaningful = [item for item in nodes if item.get("text") not in {"", "空节点", "林间空地", "未知节点"}]
    confident = [item for item in meaningful if float(item.get("confidence", 0) or 0) >= .45]
    action = next((item for item in result.get("results", []) if item.get("id") == "actionPoints"), None)
    floor = result.get("constructionRanking", {}).get("floorEvidence") or {}
    construction_score = float(candidate.get("score", 0) or 0)
    construction_margin = float(candidate.get("margin", 0) or 0)
    floor_confirmed = floor.get("status") == "confirmed"
    # Construction alone is not evidence of a map: the topology ranker must
    # always be corroborated by actual node captions, the floor title or AP.
    accepted = bool(construction_score >= .48 and len(confident) >= 5)
    return {
        "accepted": accepted,
        "elapsedMs": float(result.get("elapsedMs", 0) or 0),
        "construction": candidate.get("id"),
        "constructionScore": round(construction_score, 4),
        "constructionMargin": round(construction_margin, 4),
        "constructionAmbiguous": bool(candidate.get("ambiguous", True)),
        "floor": floor.get("floor"), "floorStatus": floor.get("status"),
        "nodeCount": len(nodes), "meaningfulNodeCount": len(meaningful),
        "confidentNodeCount": len(confident),
        "nodeLabels": [item.get("text") for item in confident],
        "actionPoints": action.get("text") if action else None,
        "cache": result.get("staticCache", {}),
        "timings": result.get("timings", {}),
    }


@dataclass
class SegmentState:
    open_after: int = 2
    close_after: int = 3
    padding: float = 4.0
    positive_run: int = 0
    negative_run: int = 0
    candidate_start: float | None = None
    active_start: float | None = None
    last_positive: float | None = None

    def push(self, timestamp: float, accepted: bool) -> list[tuple[float, float]]:
        completed = []
        if accepted:
            self.positive_run += 1
            self.negative_run = 0
            self.last_positive = timestamp
            if self.candidate_start is None:
                self.candidate_start = timestamp
            if self.active_start is None and self.positive_run >= self.open_after:
                self.active_start = max(0.0, self.candidate_start - self.padding)
        else:
            self.negative_run += 1
            self.positive_run = 0
            self.candidate_start = None
            if self.active_start is not None and self.negative_run >= self.close_after:
                completed.append((self.active_start, (self.last_positive or timestamp) + self.padding))
                self.active_start = None
                self.last_positive = None
        return completed

    def finish(self, duration: float) -> list[tuple[float, float]]:
        if self.active_start is None:
            return []
        segment = (self.active_start, min(duration, (self.last_positive or duration) + self.padding))
        self.active_start = None
        return [segment]


def write_clips(video: Path, segments: list[dict], output_dir: Path) -> list[dict]:
    outputs = []
    output_dir.mkdir(parents=True, exist_ok=True)
    for index, segment in enumerate(segments, 1):
        target = output_dir / f"{video.stem}-map-{index:03d}.mp4"
        command = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                   "-ss", f"{segment['startSeconds']:.3f}", "-to", f"{segment['endSeconds']:.3f}",
                   "-i", str(video), "-map", "0:v:0", "-map", "0:a?", "-c", "copy", str(target)]
        started = time.perf_counter()
        completed = subprocess.run(command, capture_output=True, text=True, encoding="utf-8", errors="replace")
        outputs.append({"path": str(target), "ok": completed.returncode == 0,
                        "elapsedMs": round((time.perf_counter() - started) * 1000, 2),
                        "error": completed.stderr.strip() or None})
    return outputs


def derive_segments(samples: list[dict], duration: float, args) -> list[dict]:
    """Rebuild hysteresis intervals from stored pixel-inference evidence."""
    state = SegmentState(args.open_frames, args.close_frames, args.padding_seconds)
    completed = []
    for row in samples:
        evidence = row.get("recognition") or {}
        accepted = bool(float(evidence.get("constructionScore", 0) or 0) >= .48
                        and int(evidence.get("confidentNodeCount", 0) or 0) >= 5)
        row["accepted"] = accepted
        for start, end in state.push(float(row["timestamp"]), accepted):
            completed.append({"startSeconds": round(start, 3),
                              "endSeconds": round(min(end, duration), 3)})
    for start, end in state.finish(duration):
        completed.append({"startSeconds": round(start, 3), "endSeconds": round(end, 3)})
    merged = []
    for segment in completed:
        if merged and segment["startSeconds"] <= merged[-1]["endSeconds"] + args.sample_seconds:
            merged[-1]["endSeconds"] = max(merged[-1]["endSeconds"], segment["endSeconds"])
        else:
            merged.append(dict(segment))
    for item in merged:
        item["durationSeconds"] = round(item["endSeconds"] - item["startSeconds"], 3)
    return merged


def scan_video(args, video: Path, catalog: list, lexicon: list[str]) -> dict:
    capture = cv2.VideoCapture(str(video))
    if not capture.isOpened():
        raise RuntimeError(f"cannot open video: {video}")
    fps = float(capture.get(cv2.CAP_PROP_FPS) or 30)
    frame_count = int(capture.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    duration = frame_count / fps if frame_count else 0.0
    start_at = max(0.0, min(duration, args.start_seconds))
    limit = min(duration, start_at + args.max_seconds) if args.max_seconds else duration
    rows, gate_times, recognition_times, completed_segments = [], [], [], []
    state = SegmentState(args.open_frames, args.close_frames, args.padding_seconds)
    wall_started = time.perf_counter()
    timestamp = start_at
    while timestamp <= limit:
        # File replay can seek directly to the next sample instead of decoding
        # the intervening 30 FPS. A live capture naturally supplies only the
        # newest frame and uses this exact downstream path.
        capture.set(cv2.CAP_PROP_POS_MSEC, timestamp * 1000)
        ok, source = capture.read()
        if not ok:
            break
        frame_index = int(round(capture.get(cv2.CAP_PROP_POS_FRAMES) - 1))
        started = time.perf_counter()
        normalized = normalize_game_content(source, args.content_crop)
        features = cheap_map_features(normalized)
        gate_times.append((time.perf_counter() - started) * 1000)
        evidence = None
        if features["score"] >= args.gate_threshold and features["latticeModelCount"]:
            recognition_started = time.perf_counter()
            evidence = native_map_evidence(normalized, f"video:{video.stem}", catalog, lexicon)
            recognition_times.append((time.perf_counter() - recognition_started) * 1000)
        accepted = bool(evidence and evidence["accepted"])
        for start, end in state.push(timestamp, accepted):
            completed_segments.append({"startSeconds": round(start, 3), "endSeconds": round(min(end, limit), 3)})
        rows.append({"timestamp": round(timestamp, 3), "frame": frame_index,
                     "gate": features, "recognition": evidence, "accepted": accepted})
        timestamp += args.sample_seconds
    capture.release()
    for start, end in state.finish(limit):
        completed_segments.append({"startSeconds": round(start, 3), "endSeconds": round(end, 3)})
    merged = derive_segments(rows, limit, args)
    wall = time.perf_counter() - wall_started
    return {
        "video": str(video), "source": {"fps": fps, "frames": frame_count, "durationSeconds": duration},
        "scan": {"sampleSeconds": args.sample_seconds, "samples": len(rows),
                 "nativeRecognitions": len(recognition_times), "acceptedSamples": sum(row["accepted"] for row in rows),
                 "startSeconds": start_at, "endSeconds": limit,
                 "wallSeconds": round(wall, 3), "sourceRealtimeFactor": round((limit-start_at) / wall, 3) if wall else 0,
                 "gateTiming": timing(gate_times), "recognitionTiming": timing(recognition_times)},
        "contentCrop": list(args.content_crop), "segments": merged, "samples": rows,
    }


def parse_crop(value: str) -> tuple[float, float, float, float]:
    parts = tuple(float(item) for item in value.split(","))
    if len(parts) != 4 or not (0 <= parts[0] < parts[2] <= 1 and 0 <= parts[1] < parts[3] <= 1):
        raise argparse.ArgumentTypeError("crop must be left,top,right,bottom ratios")
    return parts


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("videos", nargs="*", type=Path)
    parser.add_argument("--output-dir", type=Path, default=ROOT.parent / "视频" / "切片")
    parser.add_argument("--sample-seconds", type=float, default=2.0)
    parser.add_argument("--start-seconds", type=float, default=0.0)
    parser.add_argument("--max-seconds", type=float, default=0.0)
    parser.add_argument("--content-crop", type=parse_crop, default=parse_crop("0.008,0.014,0.875,0.889"))
    parser.add_argument("--gate-threshold", type=float, default=.36)
    parser.add_argument("--open-frames", type=int, default=2)
    parser.add_argument("--close-frames", type=int, default=3)
    parser.add_argument("--padding-seconds", type=float, default=4.0)
    parser.add_argument("--write-clips", action="store_true")
    parser.add_argument("--rescore-report", action="append", type=Path, default=[])
    args = parser.parse_args()
    args.output_dir.mkdir(parents=True, exist_ok=True)
    rescored_summaries = []
    for report_path in args.rescore_report:
        report = json.loads(report_path.read_text(encoding="utf-8"))
        args.sample_seconds = float(report["scan"]["sampleSeconds"])
        report["segments"] = derive_segments(report.get("samples", []),
                                              float(report["source"]["durationSeconds"]), args)
        report["scan"]["acceptedSamples"] = sum(bool(item.get("accepted")) for item in report.get("samples", []))
        report["rescoredMapPresence"] = {"minimumConfidentNodes": 5, "constructionScore": .48}
        if args.write_clips:
            report["clipOutputs"] = write_clips(Path(report["video"]), report["segments"], args.output_dir)
        target = args.output_dir / f"{Path(report['video']).stem}-validated-report.json"
        target.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        rescored_summaries.append({"video": report["video"], "report": str(target),
                                   "scan": report["scan"], "segments": report["segments"],
                                   "clipOutputs": report["clipOutputs"]})
        print(json.dumps({"report": str(target), "segments": report["segments"],
                          "clipOutputs": report["clipOutputs"]}, ensure_ascii=False, indent=2))
    if rescored_summaries:
        (args.output_dir / "validated-summary.json").write_text(json.dumps({
            "schemaVersion": "lcb-stream-video-probe@1", "mapPresence": {
                "minimumConfidentNodes": 5, "minimumConstructionScore": .48},
            "videos": rescored_summaries}, ensure_ascii=False, indent=2), encoding="utf-8")
    if not args.videos:
        return
    catalog, lexicon = load_native_request_assets()
    summaries = []
    for video in args.videos:
        report = scan_video(args, video.resolve(), catalog, lexicon)
        if args.write_clips:
            report["clipOutputs"] = write_clips(video.resolve(), report["segments"], args.output_dir)
        path = args.output_dir / f"{video.stem}-stream-report.json"
        path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        summaries.append({"video": str(video), "report": str(path), "scan": report["scan"],
                          "segments": report["segments"], "clipOutputs": report.get("clipOutputs", [])})
        print(json.dumps(summaries[-1], ensure_ascii=False, indent=2), flush=True)
    (args.output_dir / "stream-summary.json").write_text(
        json.dumps({"schemaVersion": "lcb-stream-video-probe@1", "videos": summaries},
                   ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
