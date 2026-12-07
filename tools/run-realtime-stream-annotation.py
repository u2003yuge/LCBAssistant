"""Replay clips at wall-clock speed through a latest-frame recognition pipeline."""
from __future__ import annotations

import argparse
import base64
import html
import json
import queue
import subprocess
import sys
import threading
import time
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native import paddleocr_recognizer as native  # noqa: E402

FONT_PATH = Path(r"C:\Windows\Fonts\msyh.ttc")
FONT = ImageFont.truetype(str(FONT_PATH), 14) if FONT_PATH.exists() else ImageFont.load_default()
SMALL = ImageFont.truetype(str(FONT_PATH), 11) if FONT_PATH.exists() else ImageFont.load_default()


def load_assets():
    raw_catalog = json.loads((ROOT / "config" / "map-constructions.json").read_text(encoding="utf-8"))
    catalog = raw_catalog.get("constructions", raw_catalog.get("templates", [])) if isinstance(raw_catalog, dict) else raw_catalog
    definitions = json.loads((ROOT / "config" / "node-recognition.json").read_text(encoding="utf-8"))
    lexicon = []
    for item in definitions.get("templates", []):
        lexicon.extend([item.get("displayName", ""), *item.get("aliases", [])])
    assets = json.loads((ROOT / "config" / "assets.json").read_text(encoding="utf-8"))
    players = []
    for key, asset in assets.get("recognition", {}).get("player", {}).items():
        if asset.get("path"):
            players.append({"id": f"player-{key}",
                            "assetKey": f"player{key[0].upper()}{key[1:]}",
                            "path": f"assets/{asset['path']}"})
    return catalog, list(dict.fromkeys(value for value in lexicon if value)), players


def normalize_game(frame, crop):
    height, width = frame.shape[:2]
    left, top, right, bottom = crop
    x1, y1 = round(width * left), round(height * top)
    x2, y2 = round(width * right), round(height * bottom)
    return cv2.resize(frame[y1:y2, x1:x2], (1280, 720), interpolation=cv2.INTER_AREA)


def encode_frame(frame):
    ok, encoded = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 92])
    if not ok:
        raise RuntimeError("frame encoding failed")
    return base64.b64encode(encoded).decode("ascii")


def recognize_geometry(frame, catalog):
    return native.process({
        "imageDataUrl": encode_frame(frame),
        "normalizeFrame": False,
        "recognizeConstruction": True,
        "autoNodeSemantics": False,
        "recognizeBosses": False,
        "recognizeNodeMarkers": False,
        "recognizeCore": False,
        "autoPlayerGrid": False,
        "nodeIconMode": "off",
        "constructionCatalog": catalog,
        "regions": [],
    })


def recognize_details(frame, ranking, catalog, lexicon, players, cache_key):
    return native.process({
        "imageDataUrl": encode_frame(frame),
        "normalizeFrame": False,
        "recognizeConstruction": False,
        "constructionRankingHint": ranking,
        "autoNodeSemantics": True,
        "recognizeBosses": True,
        "recognizeNodeMarkers": True,
        "recognizeCore": True,
        "diagnosticNodeBoxes": True,
        "autoPlayerGrid": True,
        "playerTemplates": players,
        "playerRegion": {"x": 79, "y": 95, "width": 1022, "height": 504},
        "playerThreshold": .58,
        "nodeIconMode": "fuse",
        "nodeIconSchedule": "primary",
        "constructionCatalog": catalog,
        "nodeLexicon": lexicon,
        "batchMaxWidth": 96,
        "reuseStaticRecognition": True,
        "staticCacheKey": cache_key,
        "staticCacheMaxHits": 30,
        "regions": [{"id": "actionPoints", "withoutDet": True, "digitOnly": True,
                     "roi": {"x": 1152, "y": 114, "width": 58, "height": 82}}],
    })


class LatestSlot:
    """One pending packet; newer observations replace stale queued work."""

    def __init__(self):
        self.condition = threading.Condition()
        self.packet = None
        self.closed = False

    def offer(self, packet):
        with self.condition:
            if self.closed:
                return False, False
            replaced = self.packet is not None
            self.packet = packet
            self.condition.notify()
            return True, replaced

    def take(self):
        with self.condition:
            while self.packet is None and not self.closed:
                self.condition.wait()
            if self.closed:
                return None
            packet, self.packet = self.packet, None
            return packet

    def close(self):
        with self.condition:
            self.closed = True
            self.packet = None
            self.condition.notify_all()


class RecognitionPipeline:
    def __init__(self, catalog, lexicon, players, cache_key):
        self.catalog, self.lexicon, self.players, self.cache_key = catalog, lexicon, players, cache_key
        self.geometry_slot = LatestSlot()
        self.detail_slot = LatestSlot()
        self.results = queue.Queue()
        self.lock = threading.Lock()
        self.stats = {
            "ingressOffered": 0, "geometryStarted": 0, "geometryCompleted": 0,
            "geometryPendingReplaced": 0, "detailOffered": 0, "detailStarted": 0,
            "detailCompleted": 0, "detailPendingReplaced": 0, "errors": 0,
            "geometryMs": [], "detailMs": [], "endToEndMs": [],
        }
        self.geometry_thread = threading.Thread(
            target=self.run_geometry, name="lcb-live-geometry", daemon=True)
        self.detail_thread = threading.Thread(
            target=self.run_details, name="lcb-live-details", daemon=True)
        self.geometry_thread.start()
        self.detail_thread.start()

    def increment(self, key, amount=1):
        with self.lock:
            self.stats[key] += amount

    def append(self, key, value):
        with self.lock:
            self.stats[key].append(value)

    def offer(self, frame_index, media_seconds, frame):
        packet = {"frameIndex": frame_index, "mediaSeconds": media_seconds,
                  "frame": frame.copy(), "ingressAt": time.perf_counter()}
        accepted, replaced = self.geometry_slot.offer(packet)
        if accepted:
            self.increment("ingressOffered")
            if replaced:
                self.increment("geometryPendingReplaced")
        return accepted

    def run_geometry(self):
        while True:
            packet = self.geometry_slot.take()
            if packet is None:
                return
            self.increment("geometryStarted")
            started = time.perf_counter()
            try:
                result = recognize_geometry(packet["frame"], self.catalog)
                elapsed = round((time.perf_counter() - started) * 1000, 2)
                self.increment("geometryCompleted")
                self.append("geometryMs", elapsed)
                packet["geometry"] = result
                packet["geometryMs"] = elapsed
                accepted, replaced = self.detail_slot.offer(packet)
                if accepted:
                    self.increment("detailOffered")
                    if replaced:
                        self.increment("detailPendingReplaced")
            except Exception as error:
                self.increment("errors")
                self.results.put({"frameIndex": packet["frameIndex"],
                                  "mediaSeconds": packet["mediaSeconds"],
                                  "stage": "geometry", "error": str(error)})

    def run_details(self):
        while True:
            packet = self.detail_slot.take()
            if packet is None:
                return
            self.increment("detailStarted")
            started = time.perf_counter()
            try:
                ranking = packet["geometry"].get("constructionRanking") or {}
                result = recognize_details(packet["frame"], ranking, self.catalog,
                                           self.lexicon, self.players, self.cache_key)
                elapsed = round((time.perf_counter() - started) * 1000, 2)
                end_to_end = round((time.perf_counter() - packet["ingressAt"]) * 1000, 2)
                self.increment("detailCompleted")
                self.append("detailMs", elapsed)
                self.append("endToEndMs", end_to_end)
                self.results.put({"frameIndex": packet["frameIndex"],
                                  "mediaSeconds": packet["mediaSeconds"],
                                  "completedAt": time.perf_counter(),
                                  "geometryMs": packet["geometryMs"],
                                  "detailMs": elapsed, "wallMs": end_to_end,
                                  "result": result})
            except Exception as error:
                self.increment("errors")
                self.results.put({"frameIndex": packet["frameIndex"],
                                  "mediaSeconds": packet["mediaSeconds"],
                                  "stage": "details", "error": str(error)})

    def snapshot(self):
        with self.lock:
            return {key: (list(value) if isinstance(value, list) else value)
                    for key, value in self.stats.items()}

    def close(self):
        self.geometry_slot.close()
        self.geometry_thread.join(timeout=15)
        self.detail_slot.close()
        self.detail_thread.join(timeout=15)


def project_box(box, crop, source_shape):
    height, width = source_shape[:2]
    left, top, right, bottom = crop
    x1, y1 = width * left, height * top
    sx, sy = width * (right - left) / 1280, height * (bottom - top) / 720
    x, y, box_width, box_height = box
    return (round(x1 + x * sx), round(y1 + y * sy),
            round(x1 + (x + box_width) * sx), round(y1 + (y + box_height) * sy))


def grid_alignment(result):
    """Estimate a small local translation from observed contours to grid centers.

    The native recognizer already fits scale and pitch.  Video captures can
    still contain a cropped/letterboxed map whose whole lattice is translated
    relative to the nominal seed.  Use only observed contour boxes and a
    robust median; inferred empty cells never contribute to this estimate.
    """
    values = []
    for region in (result.get("nodeRegions") or {}).values():
        observed = region.get("observedBox")
        center = region.get("center")
        if not observed or not center or len(observed) < 4 or len(center) < 2:
            continue
        ox = float(observed[0]) + float(observed[2]) / 2
        oy = float(observed[1]) + float(observed[3]) / 2
        values.append((ox - float(center[0]), oy - float(center[1])))
    if len(values) < 3:
        return (0.0, 0.0)
    dx = float(np.median([value[0] for value in values]))
    dy = float(np.median([value[1] for value in values]))
    # A large value is more likely a bad construction candidate than a
    # letterbox translation.  Do not let it move the whole overlay wildly.
    return (float(np.clip(dx, -48, 48)), float(np.clip(dy, -48, 48)))


def text_box(draw, xy, text, fill=(245, 248, 252, 255), font=SMALL, anchor="la"):
    bounds = draw.textbbox(xy, text, font=font, anchor=anchor)
    draw.rectangle((bounds[0] - 3, bounds[1] - 1, bounds[2] + 3, bounds[3] + 1), fill=(6, 10, 14, 215))
    draw.text(xy, text, fill=fill, font=font, anchor=anchor)


def build_evidence_layer(source_shape, crop, result, memory_snapshot=None):
    height, width = source_shape[:2]
    layer = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer, "RGBA")
    ranking = result.get("constructionRanking") or {}
    best = (ranking.get("candidates") or [{}])[0]
    seed = best.get("gridSeed")
    construction_id = best.get("id")
    construction = next((item for item in CATALOG if item.get("id") == construction_id), None)
    align_x, align_y = grid_alignment(result)
    if seed and construction:
        ox, oy, sx, sy = seed
        ox += align_x
        oy += align_y
        points = {item["id"]: project_box((ox + (item["column"] - 1) * sx,
                                                   oy + (item["row"] - 1) * sy, 0, 0), crop, source_shape)[:2]
                  for item in construction.get("nodes", [])}
        for left, right in construction.get("edges", []):
            if left in points and right in points:
                draw.line((*points[left], *points[right]), fill=(60, 190, 255, 145), width=2)

    regions = result.get("nodeRegions") or {}
    for item in result.get("results", []):
        ident = str(item.get("id", ""))
        if not ident.startswith("node:"):
            continue
        region = regions.get(ident) or {}
        box = region.get("observedBox") or region.get("searchBox")
        if box:
            projected = project_box(box, crop, source_shape)
            observed = bool(region.get("observedBox"))
            draw.rectangle(projected, outline=(55, 220, 255, 240) if observed else (150, 160, 175, 110), width=2 if observed else 1)
        center = region.get("center")
        if not center:
            continue
        # Prefer the measured contour center for visible cells.  For inferred
        # cells use the fitted center plus the robust lattice translation.
        if region.get("observedBox"):
            observed = region["observedBox"]
            label_center = (float(observed[0]) + float(observed[2]) / 2,
                            float(observed[1]) + float(observed[3]) / 2)
        else:
            label_center = (float(center[0]) + align_x, float(center[1]) + align_y)
        cx, cy, _, _ = project_box((label_center[0], label_center[1], 0, 0), crop, source_shape)
        label = str(item.get("text") or "unknown")
        confidence = float(item.get("confidence", 0) or 0)
        accepted = bool((item.get("semantic") or {}).get("accepted"))
        colour = (70, 245, 145, 255) if accepted else (255, 190, 65, 255)
        text_box(draw, (cx, cy + 25), f"{label} {confidence:.2f}", colour, SMALL, "ma")

    for marker in ((result.get("nodeMarkers") or {}).get("markers") or []):
        roi = marker.get("roi")
        if not roi:
            continue
        projected = project_box(roi, crop, source_shape)
        status = str(marker.get("status") or "unknown")
        marker_id = str(marker.get("markerId") or "")
        candidates = [str(value) for value in marker.get("candidates") or []]
        label = marker_id or "/".join(value.rsplit("_", 1)[-1] for value in candidates) or "标记?"
        colour = (205, 95, 255, 255) if status == "confirmed" else (245, 165, 255, 255)
        draw.rectangle(projected, outline=colour, width=3)
        text_box(draw, (projected[2], max(20, projected[1] - 2)), f"标记 {label}", colour, SMALL, "rb")

    # Re-draw markers confirmed earlier in this live session.  A single missed
    # marker scan must not make the annotation disappear from the source frame.
    if memory_snapshot and seed and construction:
        seed = [seed[0] + align_x, seed[1] + align_y, seed[2], seed[3]]
        remembered = {str(item.get("slot")): item for item in memory_snapshot.get("knownNodes", [])}
        for item in construction.get("nodes", []):
            slot = f"r{item.get('row')}c{item.get('column')}"
            markers = remembered.get(slot, {}).get("markers") or []
            if not markers:
                continue
            point = project_box((seed[0] + (item["column"] - 1) * seed[2],
                                 seed[1] + (item["row"] - 1) * seed[3], 0, 0),
                                crop, source_shape)
            for marker_index, marker_id in enumerate(markers):
                mx = point[0] + 13 + marker_index * 15
                my = max(18, point[1] - 18)
                draw.ellipse((mx - 9, my - 9, mx + 9, my + 9),
                             fill=(180, 80, 245, 225), outline=(255, 225, 255, 255), width=2)
                text_box(draw, (mx, my), str(marker_id).rsplit("_", 1)[-1],
                         (255, 255, 255, 255), SMALL, "mm")

    scan = result.get("playerScan") or {}
    if scan.get("matches"):
        match = scan["matches"][0]
        box = project_box((match.get("x", 0), match.get("y", 0),
                           match.get("width", 0), match.get("height", 0)), crop, source_shape)
        draw.rectangle(box, outline=(255, 220, 55, 255), width=4)
        text_box(draw, (box[0], max(20, box[1] - 3)), "玩家", (255, 220, 55, 255), SMALL, "lb")
    return np.array(layer), best


def composite_frame(frame, layer, dashboard):
    base = Image.fromarray(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)).convert("RGBA")
    if layer is not None:
        base.alpha_composite(Image.fromarray(layer, "RGBA"))
    draw = ImageDraw.Draw(base, "RGBA")
    draw.rectangle((0, 0, base.width, 58), fill=(5, 8, 12, 215))
    draw.text((12, 7), dashboard[0], font=FONT, fill=(245, 248, 252, 255))
    draw.text((12, 33), dashboard[1], font=SMALL, fill=(165, 210, 232, 255))
    return cv2.cvtColor(np.asarray(base.convert("RGB")), cv2.COLOR_RGB2BGR)


def composite_frame_fast(frame, layer, dashboard):
    """Blend an already-rasterized layer without allocating Pillow images."""
    output = frame
    if layer is not None:
        alpha = layer[:, :, 3:4].astype(np.float32) / 255.0
        if np.any(alpha):
            overlay = cv2.cvtColor(layer[:, :, :3], cv2.COLOR_RGB2BGR).astype(np.float32)
            base = output.astype(np.float32)
            output = np.clip(base * (1.0 - alpha) + overlay * alpha, 0, 255).astype(np.uint8)
    cv2.rectangle(output, (0, 0), (output.shape[1], 58), (5, 8, 12), thickness=-1)
    cv2.putText(output, dashboard[0], (12, 23), cv2.FONT_HERSHEY_SIMPLEX,
                .62, (245, 248, 252), 1, cv2.LINE_AA)
    cv2.putText(output, dashboard[1], (12, 48), cv2.FONT_HERSHEY_SIMPLEX,
                .42, (165, 210, 232), 1, cv2.LINE_AA)
    return output


def mux_audio(silent_path, source_path, target_path):
    command = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(silent_path),
               "-i", str(source_path), "-map", "0:v:0", "-map", "1:a?",
               "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
               "-c:a", "aac", "-shortest", "-movflags", "+faststart", str(target_path)]
    completed = subprocess.run(command, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if completed.returncode != 0:
        raise RuntimeError(completed.stderr.strip() or "ffmpeg mux failed")


def timing_summary(values):
    return {
        "meanMs": round(float(np.mean(values)), 2) if values else 0,
        "p50Ms": round(float(np.percentile(values, 50)), 2) if values else 0,
        "p95Ms": round(float(np.percentile(values, 95)), 2) if values else 0,
    }


def process_clip(path, output_dir, crop, max_seconds=0):
    capture = cv2.VideoCapture(str(path))
    if not capture.isOpened():
        raise RuntimeError(f"cannot open {path}")
    fps = float(capture.get(cv2.CAP_PROP_FPS) or 30)
    width = int(capture.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(capture.get(cv2.CAP_PROP_FRAME_HEIGHT))
    total_frames = int(capture.get(cv2.CAP_PROP_FRAME_COUNT))
    source_duration = total_frames / fps
    duration = min(source_duration, max_seconds) if max_seconds else source_duration
    output_dir.mkdir(parents=True, exist_ok=True)
    silent = output_dir / f".{path.stem}-silent.mp4"
    target = output_dir / f"{path.stem}-pipeline-annotated.mp4"
    writer = cv2.VideoWriter(str(silent), cv2.VideoWriter_fourcc(*"mp4v"), fps, (width, height))
    if not writer.isOpened():
        raise RuntimeError("cannot create annotated video")
    pipeline = RecognitionPipeline(CATALOG, LEXICON, PLAYERS, f"pipeline:{path.stem}")
    start = time.perf_counter()
    results_applied = 0
    latest = None
    latest_accepted = None
    layer = None
    best = {}
    freshness_values = []
    timeline = []
    frame_index = 0
    overlay_frames = 0
    playback_wall = 0.0
    try:
        while frame_index / fps < duration:
            ok, frame = capture.read()
            if not ok:
                break
            media_seconds = frame_index / fps
            target_wall = start + media_seconds
            delay = target_wall - time.perf_counter()
            if delay > 0:
                time.sleep(delay)
            while True:
                try:
                    update = pipeline.results.get_nowait()
                except queue.Empty:
                    break
                if update.get("result"):
                    results_applied += 1
                    latest = update
                    presence = update["result"].get("mapPresence") or {}
                    if presence.get("accepted"):
                        latest_accepted = update
                        layer, best = build_evidence_layer(frame.shape, crop, update["result"])
                    timeline.append({"frameMediaSeconds": round(media_seconds, 3),
                                     "recognizedMediaSeconds": round(update["mediaSeconds"], 3),
                                     "sourceFrameIndex": update.get("frameIndex"),
                                     "geometryMs": update.get("geometryMs"),
                                     "detailMs": update.get("detailMs"),
                                     "latencyMs": update["wallMs"], "construction": best.get("id"),
                                     "constructionScore": best.get("score"),
                                     "confidentNodes": presence.get("confidentNodeCount", 0),
                                     "mapAccepted": presence.get("accepted", False),
                                     "cache": update["result"].get("staticCache")})
            normalized = normalize_game(frame, crop)
            pipeline.offer(frame_index, media_seconds, normalized)
            if latest:
                evidence = latest_accepted or latest
                age = max(0.0, media_seconds - float(evidence["mediaSeconds"]))
                freshness_values.append(age * 1000)
                result = latest["result"]
                presence = result.get("mapPresence") or {}
                displayed_presence = (evidence["result"].get("mapPresence") or {})
                status = "地图已确认" if presence.get("accepted") else "当前帧已忽略，保留上次地图"
                first = (f"LIVE  {media_seconds:06.2f}s / {duration:06.2f}s   {status}   "
                         f"构造 {best.get('id') or '?'}   已显示节点 {displayed_presence.get('confidentNodeCount', 0)}")
                stats = pipeline.snapshot()
                geometry_coverage = 100 * stats["geometryCompleted"] / max(1, frame_index + 1)
                detail_coverage = 100 * stats["detailCompleted"] / max(1, frame_index + 1)
                second = (f"输入 {fps:.2f} FPS · 流水线 G/D覆盖 {geometry_coverage:.1f}%/{detail_coverage:.1f}% · "
                          f"结果年龄 {age:.2f}s · 端到端 {latest.get('wallMs', 0):.0f}ms · "
                          f"完成 {stats['geometryCompleted']}/{stats['detailCompleted']}")
            else:
                first = f"LIVE  {media_seconds:06.2f}s / {duration:06.2f}s   等待首个识别结果"
                stats = pipeline.snapshot()
                second = (f"输入 {fps:.2f} FPS · 每帧进入轻量入口 · "
                          f"构造/语义完成 {stats['geometryCompleted']}/{stats['detailCompleted']}")
            if layer is not None:
                overlay_frames += 1
            writer.write(composite_frame(frame, layer, (first, second)))
            frame_index += 1
        playback_wall = time.perf_counter() - start
    finally:
        capture.release()
        writer.release()
        pipeline.close()
    drain_wall = time.perf_counter() - start - playback_wall
    mux_audio(silent, path, target)
    silent.unlink(missing_ok=True)
    delivered_duration = frame_index / fps
    stats = pipeline.snapshot()
    report = {
        "input": str(path), "output": str(target), "sourceFps": fps,
        "declaredDurationSeconds": round(duration, 3),
        "sourceDurationSeconds": round(delivered_duration, 3), "framesDelivered": frame_index,
        "wallSeconds": round(playback_wall, 3),
        "pipelineDrainSeconds": round(max(0.0, drain_wall), 3),
        "playbackSpeed": round(delivered_duration / playback_wall, 4) if playback_wall else 0,
        "pipelineMode": "latest-frame-three-stage",
        "coverage": {
            "ingressFrames": stats["ingressOffered"],
            "ingressPercent": round(100 * stats["ingressOffered"] / max(1, frame_index), 2),
            "geometryFrames": stats["geometryCompleted"],
            "geometryPercent": round(100 * stats["geometryCompleted"] / max(1, frame_index), 2),
            "fullSemanticFrames": stats["detailCompleted"],
            "fullSemanticPercent": round(100 * stats["detailCompleted"] / max(1, frame_index), 2),
            "overlayFrames": overlay_frames,
            "overlayPercent": round(100 * overlay_frames / max(1, frame_index), 2),
        },
        "queues": {
            "geometryPendingReplaced": stats["geometryPendingReplaced"],
            "detailPendingReplaced": stats["detailPendingReplaced"],
            "errors": stats["errors"],
        },
        "timing": {
            "geometry": timing_summary(stats["geometryMs"]),
            "details": timing_summary(stats["detailMs"]),
            "endToEnd": timing_summary(stats["endToEndMs"]),
            "displayFreshness": timing_summary(freshness_values),
        },
        "resultsAppliedDuringPlayback": results_applied,
        "timeline": timeline,
    }
    report_path = output_dir / f"{path.stem}-pipeline-report.json"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    return report


def write_index(reports, target):
    total_frames = sum(item["framesDelivered"] for item in reports)
    total_seconds = sum(item["sourceDurationSeconds"] for item in reports)
    total_geometry = sum(item["coverage"]["geometryFrames"] for item in reports)
    total_details = sum(item["coverage"]["fullSemanticFrames"] for item in reports)
    total_overlay = sum(item["coverage"]["overlayFrames"] for item in reports)
    aggregate = (f"共 {total_frames} 帧 / {total_seconds:.1f}s · 入口覆盖 100% · "
                 f"构造覆盖 {100 * total_geometry / max(1, total_frames):.2f}% "
                 f"({total_geometry / max(.001, total_seconds):.2f} FPS) · "
                 f"完整语义覆盖 {100 * total_details / max(1, total_frames):.2f}% "
                 f"({total_details / max(.001, total_seconds):.2f} FPS) · "
                 f"有效叠加覆盖 {100 * total_overlay / max(1, total_frames):.2f}%")
    cards = []
    for item in reports:
        video = Path(item["output"]).name
        cards.append(f"""<article><h2>{html.escape(Path(item['input']).name)}</h2>
        <p>输入 {item['sourceFps']:.2f} FPS · 实际流入 {item['sourceDurationSeconds']:.2f}s ·
        墙钟 {item['wallSeconds']:.2f}s · 速率 {item['playbackSpeed']:.3f}x ·
        入口/构造/完整/叠加覆盖率 {item['coverage']['ingressPercent']:.1f}% / {item['coverage']['geometryPercent']:.1f}% /
        {item['coverage']['fullSemanticPercent']:.1f}% / {item['coverage']['overlayPercent']:.1f}% ·
        构造平均/P95 {item['timing']['geometry']['meanMs']:.1f}/{item['timing']['geometry']['p95Ms']:.1f}ms ·
        语义平均/P95 {item['timing']['details']['meanMs']:.1f}/{item['timing']['details']['p95Ms']:.1f}ms</p>
        <video controls preload="metadata" src="{html.escape(video)}"></video></article>""")
    target.write_text("""<!doctype html><meta charset="utf-8"><title>无缝流水线直播识别标注</title>
    <style>body{margin:0;background:#10151a;color:#e8eef3;font:14px 'Microsoft YaHei',sans-serif}
    main{max-width:1320px;margin:auto;padding:24px}article{margin:0 0 38px;border-top:1px solid #40505c;padding-top:12px}
    h1{font-size:24px}h2{font-size:18px}p{color:#b8c5cf}video{display:block;width:100%;background:#000}</style>
    <main><h1>按原始帧率、墙钟实速回放的三级流水线标注</h1>
    <p>每帧进入轻量入口；构造和完整语义阶段空闲后立即取得各自队列中的最新帧，不使用固定轮询间隔。</p>
    <p><strong>""" + html.escape(aggregate) + """</strong></p>"""
                      + "".join(cards) + "</main>", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("clips", nargs="+", type=Path)
    parser.add_argument("--output", type=Path,
                        default=ROOT.parent / "视频" / "切片" / "realtime-pipeline-annotations")
    parser.add_argument("--max-seconds", type=float, default=0.0)
    parser.add_argument("--content-crop", default="0.008,0.014,0.875,0.889")
    args = parser.parse_args()
    crop = tuple(float(value) for value in args.content_crop.split(","))
    reports = [process_clip(path.resolve(), args.output, crop, args.max_seconds)
               for path in args.clips]
    summary = {"schemaVersion": "lcb-realtime-annotation@1", "reports": reports}
    path = args.output / "summary.json"
    path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    write_index(reports, args.output / "index.html")
    print(json.dumps({"summary": str(path), "clips": [{key: item[key] for key in
          ("output", "sourceDurationSeconds", "wallSeconds", "playbackSpeed", "coverage", "timing")}
          for item in reports]}, ensure_ascii=False, indent=2))


CATALOG, LEXICON, PLAYERS = load_assets()
if __name__ == "__main__":
    main()
