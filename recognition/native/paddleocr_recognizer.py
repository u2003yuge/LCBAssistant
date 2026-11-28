"""MAA PaddleOCR sidecar (DB detector + CTC recognizer).

This follows MAA's OCR split: DB detection finds text boxes and the PaddleOCR
recognition model decodes each crop. ``withoutDet`` keeps the fast path for a
tightly registered field. Only pixels and explicit ROIs are accepted; sample
filenames, annotations and persistent memory are deliberately absent.
"""
from __future__ import annotations

import base64
import copy
import json
import os
import re
import struct
import sys
import time
import gc
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

# PyInstaller's hook collects ORT under ``_internal/onnxruntime/capi``.  The
# directory must be registered before importing the native extension on
# Windows; collecting the whole onnxruntime package is intentionally avoided.
if getattr(sys, "frozen", False):
    _ort_capi = Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent)) / "onnxruntime" / "capi"
    if _ort_capi.exists():
        os.environ["PATH"] = str(_ort_capi) + os.pathsep + os.environ.get("PATH", "")
        try:
            os.add_dll_directory(str(_ort_capi))
        except (AttributeError, OSError):
            pass

import cv2
import numpy as np
import onnxruntime as ort

# Small fixed-grid ROIs are faster with a bounded OpenCV worker pool than with
# the library default (which may fan out to every logical CPU).  Keep the
# historical default when unset, while allowing packaged deployments and
# benchmarks to choose a conservative limit without changing recognition.
try:
    _cv_threads = int(os.environ.get("LCB_CV_THREADS", "0"))
except ValueError:
    _cv_threads = 0
if _cv_threads > 0:
    cv2.setNumThreads(max(1, _cv_threads))
cv2.setUseOptimized(True)

# Reuse tiny morphology kernels across the many fixed-grid text ROIs.  Kernel
# construction is otherwise repeated for every node and becomes measurable
# once OCR itself is warm and empty cells are pref-filtered.
_KERNEL_DILATE_3X2 = cv2.getStructuringElement(cv2.MORPH_RECT, (3, 2))
_KERNEL_CLOSE_3X2 = cv2.getStructuringElement(cv2.MORPH_RECT, (3, 2))
_KERNEL_TOPHAT_9X5 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 5))


try:
    from .canny_construction_recognizer import SEEDS as CONSTRUCTION_SEEDS, rank_constructions
except ImportError:  # Direct script/PyInstaller entry point.
    from canny_construction_recognizer import SEEDS as CONSTRUCTION_SEEDS, rank_constructions

# Node/Electron always writes and reads JSON Lines as UTF-8. Windows otherwise
# selects the active console code page for redirected Python streams, which
# corrupts Chinese OCR text before lexical resolution.
if hasattr(sys.stdin, "reconfigure"):
    sys.stdin.reconfigure(encoding="utf-8")
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

ROOT = Path(__file__).resolve().parents[2]
PIPELINE_VERSION = "canny-maa-v126"
MAA_ROOT = ROOT / "assets" / "recognition" / "ocr" / "maa"
DET_MODEL = Path(os.environ.get("LCB_PADDLEOCR_DET", MAA_ROOT / "det" / "inference.onnx"))
REC_MODEL = Path(os.environ.get("LCB_PADDLEOCR_REC", MAA_ROOT / "rec" / "inference.onnx"))
KEYS_FILE = Path(os.environ.get("LCB_PADDLEOCR_KEYS", MAA_ROOT / "rec" / "keys.txt"))
if not DET_MODEL.exists(): DET_MODEL = Path.cwd() / "assets/recognition/ocr/maa/det/inference.onnx"
if not REC_MODEL.exists(): REC_MODEL = Path.cwd() / "assets/recognition/ocr/maa/rec/inference.onnx"
if not KEYS_FILE.exists(): KEYS_FILE = Path.cwd() / "assets/recognition/ocr/maa/rec/keys.txt"
def create_session(model):
    options = ort.SessionOptions()
    # The fixed-grid labels are decoded as one moderate batch. A 20-round
    # sustained benchmark on the target machine showed eight intra-op threads
    # reduce changed-frame P95 without degrading accuracy. Keep an override
    # because a lower-core deployment may prefer less parallelism.
    # On the reference desktop, eight ORT workers oversubscribe the small
    # fixed-grid batch and increase P95. Six workers keep the same model and
    # accuracy while reducing contention; deployments can still override
    # this with LCB_OCR_THREADS for their CPU topology.
    options.intra_op_num_threads = max(1, int(os.environ.get("LCB_OCR_THREADS", min(6, os.cpu_count() or 1))))
    # The graph is small and each request already contains a batch. Keep the
    # conservative sequential execution mode by default; deployments may
    # explicitly A/B ORT graph-level parallelism with
    # ``LCB_OCR_ORT_PARALLEL=1`` and a tuned inter-op pool.
    try:
        ort_parallel = bool(int(os.environ.get("LCB_OCR_ORT_PARALLEL", "0")))
    except ValueError:
        ort_parallel = False
    try:
        inter_threads = max(1, int(os.environ.get("LCB_OCR_INTER_THREADS", "1")))
    except ValueError:
        inter_threads = 1
    options.inter_op_num_threads = inter_threads if ort_parallel else 1
    options.execution_mode = (ort.ExecutionMode.ORT_PARALLEL
                              if ort_parallel else ort.ExecutionMode.ORT_SEQUENTIAL)
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    # ORT's memory-pattern planner can repeatedly rebuild allocations when
    # the first dimension (number of candidate labels) changes between
    # frames. Keep ORT's historical optimized default and expose an opt-out
    # for long-running monitor A/B tests (``LCB_OCR_MEM_PATTERN=0``). The
    # effect is hardware- and load-dependent; it must not be enabled blindly
    # from a single noisy benchmark.
    # Long-running live monitoring should return temporary inference buffers
    # to the process allocator instead of retaining the largest frame ever
    # seen.  This trades a small amount of allocator churn for a much flatter
    # Private Bytes curve.  It is enabled by default for the app and can be
    # disabled for benchmark comparisons with LCB_OCR_LOW_MEMORY=0.
    try:
        low_memory = bool(int(os.environ.get("LCB_OCR_LOW_MEMORY", "1")))
    except ValueError:
        low_memory = True
    options.enable_cpu_mem_arena = not low_memory
    if low_memory:
        options.enable_mem_pattern = False
    try:
        options.enable_mem_pattern = bool(int(os.environ.get(
            "LCB_OCR_MEM_PATTERN", "0" if low_memory else "1")))
    except ValueError:
        options.enable_mem_pattern = not low_memory
    available = ort.get_available_providers()
    requested = os.environ.get("LCB_OCR_PROVIDER", "auto").lower()
    accelerated = [name for name in ("CUDAExecutionProvider", "DmlExecutionProvider") if name in available]
    providers = accelerated + ["CPUExecutionProvider"] if requested == "auto" and accelerated else ["CPUExecutionProvider"]
    if requested not in {"", "auto", "cpu"}:
        provider = next((name for name in available if name.lower().startswith(requested)), None)
        if provider:
            providers = [provider, "CPUExecutionProvider"] if provider != "CPUExecutionProvider" else [provider]
    return ort.InferenceSession(str(model), sess_options=options, providers=providers)


class LazyOrtSession:
    """Create the heavyweight ONNX session on its first real inference."""
    def __init__(self, model, enabled=True, factory=create_session):
        self.model = Path(model)
        self.enabled = bool(enabled and self.model.exists())
        self.factory = factory
        self._session = None
        self._lock = threading.RLock()

    @property
    def loaded(self):
        return self._session is not None

    def _get(self):
        global LAST_MODEL_USE_AT
        if not self.enabled:
            return None
        if self._session is None:
            with self._lock:
                if self._session is None:
                    self._session = self.factory(self.model)
        LAST_MODEL_USE_AT = time.monotonic()
        return self._session

    def run(self, outputs, feeds, *args, **kwargs):
        session = self._get()
        if session is None:
            raise RuntimeError(f"ONNX model unavailable: {self.model}")
        # Model exports normally use `x`; adapt safely if a replacement MAA
        # export changes the single input name without forcing eager loading.
        inputs = session.get_inputs()
        if len(feeds) == 1 and inputs and inputs[0].name not in feeds:
            feeds = {inputs[0].name: next(iter(feeds.values()))}
        return session.run(outputs, feeds, *args, **kwargs)

    def get_providers(self):
        return self._session.get_providers() if self._session is not None else []

    def release(self):
        with self._lock:
            self._session = None


LAST_MODEL_USE_AT = 0.0
DET_SESSION = LazyOrtSession(DET_MODEL, enabled=DET_MODEL.exists())
REC_SESSION = LazyOrtSession(REC_MODEL, enabled=REC_MODEL.exists())
DET_INPUT = "x"
REC_INPUT = "x"


def _warmup_recognition_session():
    """Compile the fixed recognition shape before the first real frame.

    ONNX Runtime may lazily allocate graph kernels and memory arenas on the
    first ``Session.run``.  Paying that cost while handling the first desktop
    screenshot creates a large one-off latency spike.  The production path
    uses a padded 48x96 recognition tensor, so a single blank inference is a
    representative and deterministic warm-up.  It is intentionally opt-out
    for constrained/offline environments (``LCB_OCR_WARMUP=0``).
    """
    try:
        enabled = bool(int(os.environ.get("LCB_OCR_WARMUP", "1")))
    except ValueError:
        enabled = True
    if not enabled or REC_SESSION is None:
        return
    try:
        # Warm the singleton shape and the two batch sizes used by the fixed
        # grid (small floors and dense 5-row floors). ORT specialises kernels
        # and arenas lazily per dynamic first dimension; warming only 1x...
        # leaves the first real 20/31/40-crop request paying that setup cost.
        # Keep this bounded and configurable because startup latency matters
        # for one-shot CLI callers while monitor mode benefits from a stable
        # first frame. ``LCB_OCR_WARMUP_BATCHES=0`` disables the extra batches.
        # Keep the historical singleton warm-up as the default; larger batch
        # warm-ups are opt-in because they add startup work and did not
        # consistently reduce tail latency on the reference CPU.
        raw_batches = os.environ.get("LCB_OCR_WARMUP_BATCHES", "1")
        batches = []
        for token in raw_batches.split(","):
            try:
                value = int(token.strip())
            except ValueError:
                continue
            if value > 0 and value <= 64 and value not in batches:
                batches.append(value)
        for batch_size in batches or [1]:
            blank = np.zeros((batch_size, 3, 48, 96), dtype=np.float32)
            REC_SESSION.run(None, {REC_INPUT: blank})
    except Exception:
        # Warm-up is an optimization only; an unusual provider or test double
        # must not make the recognizer unavailable.
        return


# The MAA dictionary is one class per line.  Iterating the raw string would
# interleave every UTF-8 character/newline and shift all ONNX class indices.
KEYS = KEYS_FILE.read_text(encoding="utf-8").splitlines()
# MAA's NCNN decoder and PaddleOCR's CTCLabelDecode both construct the class
# table as [blank] + keys.  The ONNX model has 6902 classes for 6901 keys, so
# dictionary character N is emitted at model index N + 1.
BLANK_INDEX = 0
DIGIT_INDICES = {index + 1: char for index, char in enumerate(KEYS) if len(char) == 1 and char in "0123456789"}
STATIC_RECOGNITION_CACHE = {}
FAST_FRAME_PROBE_CACHE = {}
# The renderer sends a fast gate request immediately before a full request for
# the same normalized pixels. Keep only a couple of short-lived decoded frames
# so the full request can reuse the ndarray and avoid a second PNG/WebP decode;
# skipped gate frames naturally expire without becoming a video-frame cache.
DECODED_FRAME_CACHE = {}
DECODED_FRAME_CACHE_MAX_ENTRIES = 2
DECODED_FRAME_CACHE_TTL_SECONDS = 1.5
STATIC_CACHE_MAX_ENTRIES = 8
STATIC_CACHE_MAX_HITS = 180


def release_idle_model_sessions(now=None):
    """Release OCR model arenas after an idle interval; fast gates stay light."""
    global LAST_MODEL_USE_AT
    try:
        idle_seconds = max(5.0, float(os.environ.get("LCB_OCR_MODEL_IDLE_SECONDS", "20")))
    except ValueError:
        idle_seconds = 20.0
    now = time.monotonic() if now is None else float(now)
    if now - LAST_MODEL_USE_AT < idle_seconds:
        return False
    loaded = REC_SESSION.loaded or DET_SESSION.loaded
    if not loaded:
        return False
    REC_SESSION.release()
    DET_SESSION.release()
    DECODED_FRAME_CACHE.clear()
    LAST_MODEL_USE_AT = 0.0
    gc.collect()
    return True


def quick_map_likeness(image):
    """High-recall low-resolution gate for obvious non-map frames."""
    small = cv2.resize(image, (320, 180), interpolation=cv2.INTER_AREA)
    core = small[22:148, 22:292]
    gray = cv2.cvtColor(core, cv2.COLOR_BGR2GRAY)
    hsv = cv2.cvtColor(core, cv2.COLOR_BGR2HSV)
    edges = cv2.Canny(cv2.GaussianBlur(gray, (3, 3), 0), 45, 125)
    coloured = ((hsv[..., 1] > 55) & (hsv[..., 2] > 72)).astype(np.uint8) * 255
    coloured = cv2.morphologyEx(coloured, cv2.MORPH_CLOSE,
                                np.ones((3, 3), np.uint8))
    count, _, stats, centers = cv2.connectedComponentsWithStats(coloured, 8)
    islands = []
    for index in range(1, count):
        _, _, width, height, area = map(int, stats[index])
        if 8 <= area <= 420 and 3 <= width <= 34 and 3 <= height <= 28:
            islands.append((float(centers[index][0]), float(centers[index][1])))
    blackhat = cv2.morphologyEx(gray, cv2.MORPH_BLACKHAT,
                               np.ones((13, 3), np.uint8))
    _, ink = cv2.threshold(blackhat, 20, 255, cv2.THRESH_BINARY)
    ink = cv2.morphologyEx(ink, cv2.MORPH_CLOSE, np.ones((5, 1), np.uint8))
    label_count = 0
    for contour in cv2.findContours(ink, cv2.RETR_EXTERNAL,
                                    cv2.CHAIN_APPROX_SIMPLE)[0]:
        _, y, width, height = cv2.boundingRect(contour)
        if 4 <= width <= 42 and 1 <= height <= 8 and 4 <= y <= gray.shape[0] - 3:
            label_count += 1
    xs, ys = {}, {}
    for x, y in islands:
        xs[round(x / 10)] = xs.get(round(x / 10), 0) + 1
        ys[round(y / 8)] = ys.get(round(y / 8), 0) + 1
    aligned = (sum(value for value in xs.values() if value >= 2)
               + sum(value for value in ys.values() if value >= 3))
    edge_fraction = float(np.mean(edges > 0))
    dark_fraction = float(np.mean(gray < 70))
    score = float(
        .30 * np.clip((len(islands) - 3) / 13, 0, 1)
        + .24 * np.clip((label_count - 5) / 28, 0, 1)
        + .25 * np.clip((aligned - 3) / 18, 0, 1)
        + .11 * np.clip(1 - abs(dark_fraction - .56) / .48, 0, 1)
        + .10 * np.clip(1 - abs(edge_fraction - .12) / .12, 0, 1))
    return {"score": round(score, 4), "islands": len(islands),
            "labelBands": label_count, "alignedEvidence": aligned,
            "edgeFraction": round(edge_fraction, 5),
            "darkFraction": round(dark_fraction, 5)}
STATIC_NODE_TEXT_DELTA = .06
STATIC_PLAYER_DELTA = .018


def static_frame_signature(image, construction=None):
    """Build conservative scene/text signatures for monitoring reuse.

    The low-frequency scene signature catches map/layer changes while being
    tolerant of local animation. Per-node text strips prevent stale semantics
    when a node changes without a large background change.
    """
    x, y, width, height = (construction or {}).get('mapRoi', (79, 95, 1022, 504))
    # Convert once per frame.  The previous implementation converted every
    # text strip and player candidate independently (up to 60 small OpenCV
    # calls), although all signatures use the same grayscale representation.
    # A shared view preserves pixel values while reducing static-cache CPU.
    frame_gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    map_gray = frame_gray[y:y + height, x:x + width]
    scene = cv2.resize(map_gray, (128, 64), interpolation=cv2.INTER_AREA)
    scene = cv2.GaussianBlur(scene, (7, 7), 0)
    edges = cv2.Canny(scene, 35, 110)
    node_text = {}
    player_nodes = {}
    if construction:
        seed = construction.get('gridSeed') or CONSTRUCTION_SEEDS.get(f"{construction['rows']}x{construction['columns']}")
        if seed:
            ox, oy, sx, sy = seed
            for node in sorted(construction["nodes"], key=lambda item: (item["row"], item["column"])):
                cx = round(ox + (node["column"] - 1) * sx)
                cy = round(oy + (node["row"] - 1) * sy)
                node_key = f"node:r{int(node['row'])}c{int(node['column'])}"
                scale = float(np.clip(min(sx, sy)/101., .7, 1.8))
                gray = frame_gray[max(0, round(cy + 15*scale)):min(image.shape[0], round(cy + 51*scale)),
                                  max(0, round(cx - 46*scale)):min(image.shape[1], round(cx + 46*scale))]
                if gray.size:
                    # Construction catalog ids include a floor prefix (for
                    # example ``f2-r1-c1``), while public OCR/cache ids are
                    # deliberately floor-independent (``node:r1c1``). Keep
                    # the signature in the same namespace as ``regions``.
                    node_text[node_key] = cv2.resize(
                        gray, (46, 18), interpolation=cv2.INTER_AREA)
                # Player marker matching uses a larger centre crop than the
                # text strip.  Keeping one compact signature per fixed-grid
                # candidate makes a move invalidate only the player result,
                # while preserving the independent map/text cache decision.
                marker_gray = frame_gray[max(0, cy - 36):min(image.shape[0], cy + 36),
                                         max(0, cx - 36):min(image.shape[1], cx + 36)]
                if marker_gray.size:
                    player_nodes[node_key] = cv2.resize(
                        marker_gray, (24, 24), interpolation=cv2.INTER_AREA)
    # Keep the aggregate for low-cost diagnostics, but preserve each text strip
    # as well. A single changed label is otherwise diluted by thirty unchanged
    # nodes and cannot be safely separated from a fully static frame.
    text = (np.concatenate([node_text[key].ravel() for key in sorted(node_text)])
            if node_text else np.empty(0, np.uint8))
    # Action points are dynamic but spatially isolated. Keep a separate small
    # signature so an unchanged counter never pays for another CTC batch on
    # every monitored frame, without allowing a changed counter to become
    # stale along with the static map cache.
    action = frame_gray[114:196, 1152:1210]
    action = cv2.resize(action, (29, 41), interpolation=cv2.INTER_AREA)
    return {"scene": scene, "edges": edges, "text": text,
            "nodeText": node_text, "playerNodes": player_nodes,
            "action": action}


def static_frame_analysis(previous, current):
    """Classify a monitored frame without conflating map and label changes.

    ``sceneStable`` permits reuse of the cached construction. ``changedNodeIds``
    enumerates only fixed-grid labels that must be sent through the next OCR
    batch. Missing/mismatched strips are deliberately treated as changes.
    """
    if (previous["scene"].shape != current["scene"].shape
            or previous.get("edges", np.empty(0)).shape != current.get("edges", np.empty(0)).shape
            or previous.get("action", np.empty(0)).shape != current.get("action", np.empty(0)).shape):
        return {"sceneStable": False, "textStable": False, "playerStable": False,
                "changedNodeIds": [], "changedPlayerIds": [],
                "changeClass": "major", "majorSceneChange": True,
                "differences": {"scene": 1.0, "edges": 1.0, "text": 1.0,
                                "action": 1.0, "player": 1.0,
                                "changedBlockRatio": 1.0, "histogram": 1.0,
                                "normalizedScene": 1.0}}
    scene = float(np.mean(cv2.absdiff(previous["scene"], current["scene"])) / 255.0)
    previous_scene = previous["scene"].astype(np.float32)
    current_scene = current["scene"].astype(np.float32)
    previous_scene = (previous_scene - previous_scene.mean()) / (previous_scene.std() + 1e-4)
    current_scene = (current_scene - current_scene.mean()) / (current_scene.std() + 1e-4)
    normalized_scene = float(np.mean(np.abs(previous_scene - current_scene)))
    edges = float(np.mean(previous["edges"] != current["edges"]))
    scene_delta = cv2.absdiff(previous["scene"], current["scene"]).astype(np.float32) / 255.0
    # A mean alone dilutes a map transition when side panels or black padding
    # stay unchanged. Aggregate 8x8 blocks so a change covering most of the
    # playable map remains distinguishable from one animated node/particle.
    block_height, block_width = 8, 8
    usable_height = scene_delta.shape[0] // block_height * block_height
    usable_width = scene_delta.shape[1] // block_width * block_width
    blocks = scene_delta[:usable_height, :usable_width].reshape(
        usable_height // block_height, block_height,
        usable_width // block_width, block_width).mean(axis=(1, 3))
    changed_block_ratio = float(np.mean(blocks > .055)) if blocks.size else 0.0
    previous_hist = cv2.calcHist([previous["scene"]], [0], None, [32], [0, 256])
    current_hist = cv2.calcHist([current["scene"]], [0], None, [32], [0, 256])
    cv2.normalize(previous_hist, previous_hist, alpha=1, norm_type=cv2.NORM_L1)
    cv2.normalize(current_hist, current_hist, alpha=1, norm_type=cv2.NORM_L1)
    histogram_distance = float(cv2.compareHist(previous_hist, current_hist, cv2.HISTCMP_BHATTACHARYYA))
    action = (float(np.mean(np.abs(previous["action"].astype(np.int16) - current["action"].astype(np.int16))) / 255.0)
              if previous.get("action", np.empty(0)).size else 0.0)
    previous_nodes = previous.get("nodeText", {})
    current_nodes = current.get("nodeText", {})
    changed_ids, node_deltas = [], []
    for node_id in sorted(set(previous_nodes) | set(current_nodes)):
        before, after = previous_nodes.get(node_id), current_nodes.get(node_id)
        if before is None or after is None or before.shape != after.shape:
            changed_ids.append(node_id)
            node_deltas.append(1.0)
            continue
        delta = float(np.mean(np.abs(before.astype(np.int16) - after.astype(np.int16))) / 255.0)
        node_deltas.append(delta)
        if delta > STATIC_NODE_TEXT_DELTA:
            changed_ids.append(node_id)
    text = float(np.mean(node_deltas)) if node_deltas else 0.0
    previous_players = previous.get("playerNodes", {})
    current_players = current.get("playerNodes", {})
    changed_player_ids, player_deltas = [], []
    for player_id in sorted(set(previous_players) | set(current_players)):
        before, after = previous_players.get(player_id), current_players.get(player_id)
        if before is None or after is None or before.shape != after.shape:
            changed_player_ids.append(player_id)
            player_deltas.append(1.0)
            continue
        delta = float(np.mean(np.abs(before.astype(np.int16) - after.astype(np.int16))) / 255.0)
        player_deltas.append(delta)
        if delta > STATIC_PLAYER_DELTA:
            changed_player_ids.append(player_id)
    player = float(np.mean(player_deltas)) if player_deltas else 0.0
    player_max = float(max(player_deltas, default=0.0))
    major_scene_change = bool(
        normalized_scene >= .50 or scene >= .12 or histogram_distance >= .34
        or (changed_block_ratio >= .52 and (scene >= .055 or edges >= .14)))
    scene_stable = scene <= .035 and edges <= .08 and changed_block_ratio <= .24
    local_change = bool(not major_scene_change and (
        not scene_stable or changed_ids or changed_player_ids or action > .006))
    change_class = "major" if major_scene_change else "local" if local_change else "stable"
    differences = {"scene": round(scene, 5), "edges": round(edges, 5),
                   "changedBlockRatio": round(changed_block_ratio, 5),
                   "histogram": round(histogram_distance, 5),
                   "normalizedScene": round(normalized_scene, 5),
                   "text": round(text, 5), "action": round(action, 5),
                   "player": round(player, 5),
                   "playerMax": round(player_max, 5)}
    return {"sceneStable": scene_stable, "textStable": not changed_ids,
            "playerStable": not changed_player_ids,
            "changedNodeIds": changed_ids,
            "changedPlayerIds": changed_player_ids,
            "changeClass": change_class,
            "majorSceneChange": major_scene_change,
            "differences": differences}


def static_frame_matches(previous, current):
    analysis = static_frame_analysis(previous, current)
    return analysis["sceneStable"] and analysis["textStable"], analysis["differences"]


def decode_request_frame(request):
    """Decode a request, reusing the immediately preceding gate frame.

    Electron/browser transports currently send the normalized image once to
    the fast gate and again to the authoritative recognizer. The two requests
    are serialized by the JSONL sidecar, so the gate can safely publish its
    decoded array under a short-lived token. This is an optimization only:
    missing or expired entries always fall back to ordinary decoding.
    """
    frame_key = str(request.get("frameCacheKey", ""))[:160]
    now = time.monotonic()
    for key, entry in list(DECODED_FRAME_CACHE.items()):
        if now - entry.get("created", 0.0) > DECODED_FRAME_CACHE_TTL_SECONDS:
            DECODED_FRAME_CACHE.pop(key, None)
    if frame_key and request.get("reuseDecodedFrame"):
        entry = DECODED_FRAME_CACHE.pop(frame_key, None)
        if entry is not None:
            return entry["image"], True
        if not request.get("imageDataUrl"):
            raise ValueError("decoded-frame cache miss; retry with image payload")
    if not request.get("imageDataUrl"):
        raise ValueError("imageDataUrl is required when no decoded frame is available")
    image = decode_image(request["imageDataUrl"], full_resolution=bool(request.get("normalizeFrame")))
    if (frame_key and request.get("fastFrameProbe")
            and not request.get("deferDecodedFrameCache")):
        DECODED_FRAME_CACHE[frame_key] = {"image": image, "created": now}
        while len(DECODED_FRAME_CACHE) > DECODED_FRAME_CACHE_MAX_ENTRIES:
            DECODED_FRAME_CACHE.pop(next(iter(DECODED_FRAME_CACHE)))
    return image, False


def retain_decoded_probe_frame(frame_key, image):
    """Keep only a probe frame that is about to enter authoritative OCR."""
    if not frame_key or image is None:
        return
    now = time.monotonic()
    for key, entry in list(DECODED_FRAME_CACHE.items()):
        if now - entry.get("created", 0.0) > DECODED_FRAME_CACHE_TTL_SECONDS:
            DECODED_FRAME_CACHE.pop(key, None)
    DECODED_FRAME_CACHE[frame_key] = {"image": image, "created": now}
    while len(DECODED_FRAME_CACHE) > DECODED_FRAME_CACHE_MAX_ENTRIES:
        DECODED_FRAME_CACHE.pop(next(iter(DECODED_FRAME_CACHE)))


def fast_frame_probe(image, cache_key):
    """Select stable, incremental, full, or slow-discovery processing."""
    started = time.perf_counter()
    likeness = quick_map_likeness(image)
    settle_gray = cv2.cvtColor(image[95:599, 79:1101], cv2.COLOR_BGR2GRAY)
    settle_gray = cv2.GaussianBlur(cv2.resize(settle_gray, (128, 64),
                                               interpolation=cv2.INTER_AREA), (5, 5), 0)
    previous_probe = FAST_FRAME_PROBE_CACHE.get(cache_key) if cache_key else None
    settle_delta = None
    normalized_settle_delta = None
    settled_run = 0
    if previous_probe is not None and previous_probe["scene"].shape == settle_gray.shape:
        settle_delta = float(np.mean(cv2.absdiff(previous_probe["scene"], settle_gray)) / 255.0)
        before = previous_probe["scene"].astype(np.float32)
        after = settle_gray.astype(np.float32)
        before = (before - before.mean()) / (before.std() + 1e-4)
        after = (after - after.mean()) / (after.std() + 1e-4)
        normalized_settle_delta = float(np.mean(np.abs(before - after)))
        if settle_delta <= .025 and normalized_settle_delta <= .24:
            settled_run = int(previous_probe.get("settledRun", 0)) + 1
    if cache_key:
        FAST_FRAME_PROBE_CACHE[cache_key] = {"scene": settle_gray, "settledRun": settled_run}
        while len(FAST_FRAME_PROBE_CACHE) > STATIC_CACHE_MAX_ENTRIES:
            FAST_FRAME_PROBE_CACHE.pop(next(iter(FAST_FRAME_PROBE_CACHE)))
    cache_entry = STATIC_RECOGNITION_CACHE.get(cache_key) if cache_key else None
    analysis = None
    player_anchor_delta = None
    if cache_entry and cache_entry.get("signature"):
        ranking = cache_entry.get("constructionRanking") or {}
        best = (ranking.get("candidates") or [{}])[0]
        seed = best.get("gridSeed")
        previous_nodes = cache_entry["signature"].get("nodeText") or {}
        if seed and previous_nodes:
            node_records = []
            for key in previous_nodes:
                match = re.search(r"r(\d+)c(\d+)", key)
                if match:
                    node_records.append({"row": int(match.group(1)),
                                         "column": int(match.group(2))})
            probe_construction = {
                "rows": max((node["row"] for node in node_records), default=0),
                "columns": max((node["column"] for node in node_records), default=0),
                "nodes": node_records, "gridSeed": seed,
                "mapRoi": best.get("mapRoi", (79, 95, 1022, 504)),
            }
            current = static_frame_signature(image, probe_construction)
            analysis = static_frame_analysis(cache_entry["signature"], current)
            matches = (cache_entry.get("playerScan") or {}).get("matches") or []
            if matches:
                match = re.search(r"r(\d+)[-]?c(\d+)",
                                  str(matches[0].get("candidateId", "")))
                if match:
                    key = f"node:r{int(match.group(1))}c{int(match.group(2))}"
                    before = cache_entry["signature"].get("playerNodes", {}).get(key)
                    after = current.get("playerNodes", {}).get(key)
                    if (before is not None and after is not None
                            and before.shape == after.shape):
                        player_anchor_delta = float(np.mean(np.abs(
                            before.astype(np.int16) - after.astype(np.int16))) / 255.0)
    map_likely = bool(likeness["score"] >= .28 and
                      (likeness["islands"] >= 4 or likeness["labelBands"] >= 12))
    reasons = []
    if analysis is None:
        action = "full" if map_likely else "slow-probe"
        reasons.append("no-authoritative-baseline")
    elif analysis["majorSceneChange"]:
        # Transitions and commentary overlays can retain a few colourful
        # islands. Require stronger lattice evidence before paying for a full
        # recognition; low-scoring candidates remain on slow discovery.
        major_map_likely = bool(map_likely and likeness["score"] >= .55
                                and likeness["alignedEvidence"] >= 14)
        action = ("full" if major_map_likely and settled_run >= 2
                  else "wait-settle" if major_map_likely else "slow-probe")
        reasons.append("major-scene-change")
    else:
        differences = analysis.get("differences") or {}
        if analysis.get("changedNodeIds"):
            reasons.append("node-label-change")
        # The AP badge has a continuous glow/spinner. Small pixel deltas are
        # not counter changes and were causing almost every video frame to
        # request OCR. A real counter transition is much larger and is also
        # accompanied by the player/node channel in normal movement.
        if differences.get("action", 0) > .12:
            reasons.append("action-point-change")
        # Idle animation perturbs one 24x24 candidate. A real move changes the
        # old and new candidates even when AP is unchanged, so player motion
        # is an independent trigger and only requires distributed grid change.
        changed_players = analysis.get("changedPlayerIds") or []
        player_slots = []
        for player_id in changed_players:
            match = re.search(r"r(\d+)c(\d+)", player_id)
            if match:
                player_slots.append((int(match.group(1)), int(match.group(2))))
        distributed_player_change = any(
            abs(first[0] - second[0]) + abs(first[1] - second[1]) >= 1
            for index, first in enumerate(player_slots)
            for second in player_slots[index + 1:])
        if (distributed_player_change and
                (differences.get("playerMax", 0) >= .035
                 or differences.get("player", 0) >= .018)):
            reasons.append("player-region-change")
        if reasons:
            action = "incremental"
        else:
            action = "skip"
            reasons.append("stable-player-and-map")
    return {
        "available": True, "engine": "blackflow-fast-frame-probe",
        "recommendedAction": action,
        "shouldRecognize": action in {"full", "incremental"},
        "mapLikely": map_likely, "mapLikeness": likeness,
        "hasAuthoritativeBaseline": bool(cache_entry),
        "changeClass": (analysis or {}).get("changeClass", "initial"),
        "changedNodeIds": (analysis or {}).get("changedNodeIds", []),
        "changedPlayerIds": (analysis or {}).get("changedPlayerIds", []),
        "differences": (analysis or {}).get("differences"),
        "playerAnchorDelta": (round(player_anchor_delta, 5)
                              if player_anchor_delta is not None else None),
        "settling": {"stableRun": settled_run,
                     "pixelDelta": round(settle_delta, 5) if settle_delta is not None else None,
                     "normalizedDelta": (round(normalized_settle_delta, 5)
                                         if normalized_settle_delta is not None else None)},
        "reasons": reasons,
        "elapsedMs": round((time.perf_counter() - started) * 1000, 2),
    }


def levenshtein(left, right):
    if len(left) < len(right):
        left, right = right, left
    previous = list(range(len(right) + 1))
    for index, char in enumerate(left, 1):
        current = [index]
        for other_index, other in enumerate(right, 1):
            current.append(min(current[-1] + 1, previous[other_index] + 1,
                               previous[other_index - 1] + (char != other)))
        previous = current
    return previous[-1]


def longest_common_substring(left, right):
    previous = [0] * (len(right) + 1)
    best = 0
    for char in left:
        current = [0]
        for index, other in enumerate(right, 1):
            value = previous[index - 1] + 1 if char == other else 0
            current.append(value)
            best = max(best, value)
        previous = current
    return best


def resolve_node_text(raw_text, confidence, lexicon):
    """Resolve OCR only against an explicit runtime lexicon.

    The function has no sample identity or history. Exact text is strong
    evidence even when CTC confidence is slightly below 0.90; partial text
    still needs both lexical separation and a conservative score.
    """
    compact = re.sub(r"[^\u3400-\u9fffA-Za-z0-9]", "", str(raw_text or ""))
    if not compact:
        return {"raw": raw_text, "prediction": "空节点", "nearest": "空节点",
                "similarity": 1.0, "margin": 1.0, "confidence": float(confidence),
                "accepted": True, "runnerUp": None, "exact": False}
    ranked = []
    for label in lexicon:
        normalized = re.sub(r"[^\u3400-\u9fffA-Za-z0-9]", "", str(label))
        if not normalized:
            continue
        similarity = 1.0 - levenshtein(compact, normalized) / max(1, len(compact), len(normalized))
        if compact in normalized or normalized in compact:
            similarity = max(similarity, min(len(compact), len(normalized)) / max(len(compact), len(normalized)))
        common = longest_common_substring(compact, normalized)
        if common >= 2:
            similarity = max(similarity, min(.95, .55 + common * .10))
        ranked.append((similarity, normalized == compact, str(label)))
    ranked.sort(reverse=True)
    if not ranked:
        return {"raw": raw_text, "prediction": "未知节点", "nearest": None,
                "similarity": 0.0, "margin": 0.0, "confidence": float(confidence),
                "accepted": False, "runnerUp": None, "exact": False}
    best = ranked[0]
    runner = ranked[1] if len(ranked) > 1 else (0.0, False, None)
    margin = best[0] - runner[0]
    # Chinese OCR occasionally substitutes one glyph while preserving the
    # rest of a long label (for example ``案急作战`` for ``紧急作战``).  A
    # long common substring covering most of the lexicon entry is stronger
    # evidence than a fixed margin against a short suffix such as ``作战``.
    common = longest_common_substring(compact, best[2])
    coverage = common / max(1, len(best[2]))
    recovered = (len(compact) >= 4 and best[0] >= .80 and
                 float(confidence) >= .80 and coverage >= .65 and margin >= .08)
    # Downsampled Chinese labels can corrupt two glyphs while retaining a
    # discriminative three-glyph run (for example ``知的凶``).  For labels of
    # at least five glyphs, that structure plus a clear lexical lead is still
    # stronger than a forced Top-1 guess.  Keep this narrower than the normal
    # acceptance path so short, visually similar labels remain ambiguous.
    noisy_long_recovery = (len(compact) >= 5 and len(best[2]) >= 5 and
                           best[0] >= .82 and float(confidence) >= .62 and
                           coverage >= .55 and margin >= .08)
    accepted = best[1] or (best[0] >= .72 and margin >= .12) or recovered or noisy_long_recovery
    return {"raw": raw_text, "prediction": best[2] if accepted else "未知节点",
            "nearest": best[2], "similarity": round(best[0], 4),
            "margin": round(margin, 4), "confidence": round(float(confidence), 4),
            "accepted": accepted, "runnerUp": runner[2], "exact": best[1]}


def should_fallback_node(result, fallback_confidence=.65, wide_context=False):
    """Return whether a node result needs an additional OCR view.

    Exact high-confidence dictionary hits do not need a second view.  The
    resolver uses a zero margin when no lexical runner-up exists, so margin
    alone must not classify such a result as ambiguous.  Keeping this policy
    in a small pure helper makes the latency/accuracy trade-off testable and
    prevents future scheduling changes from silently broadening the fallback
    batch.
    """
    if wide_context:
        return True
    if not result.get("accepted"):
        return True
    try:
        confidence = float(result.get("confidence", 0.0))
    except (TypeError, ValueError):
        confidence = 0.0
    try:
        margin = float(result.get("margin", 0.0))
    except (TypeError, ValueError):
        margin = 0.0
    if confidence < float(fallback_confidence):
        return True
    return margin < .10 and not (result.get("exact") and confidence >= .90)

def decode_image(value: str, full_resolution=False):
    raw = base64.b64decode(value.split(",", 1)[1] if "," in value else value)
    flags = cv2.IMREAD_COLOR
    # Electron screenshots are PNG. The production pipeline normalizes every
    # frame to 1280x720, so decoding a substantially larger source at full
    # resolution only creates pixels that are immediately discarded. OpenCV's
    # reduced PNG decoder performs the shrink while inflating the image and is
    # materially cheaper for desktop captures. The aggressive policy is opt-in
    # because 2K screenshots contain thin Chinese strokes that can lose a
    # glyph when decoded at half size before normalization. The default keeps
    # the validated historical full/half policy; set LCB_DECODE_REDUCE=1 only
    # after measuring the target capture resolution and OCR accuracy.
    if not full_resolution and raw.startswith(b"\x89PNG\r\n\x1a\n") and len(raw) >= 24:
        width, height = struct.unpack(">II", raw[16:24])
        try:
            reduce_enabled = bool(int(os.environ.get("LCB_DECODE_REDUCE", "0")))
        except ValueError:
            reduce_enabled = True
        if reduce_enabled:
            if width >= 3400 and height >= 1900:
                flags = cv2.IMREAD_REDUCED_COLOR_4
            elif width >= 1800 and height >= 1000:
                flags = cv2.IMREAD_REDUCED_COLOR_2
        elif width >= 2560 and height >= 1440:
            flags = cv2.IMREAD_REDUCED_COLOR_2
    image = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), flags)
    if image is None: raise ValueError("无法解码截图")
    return image


def normalize_input_frame(image, target_width=1280, target_height=720):
    """Normalize captures once in native code so every caller sees identical text pixels."""
    if os.environ.get('LCB_FRAME_MODE', 'content') != 'legacy':
        try:
            from .frame_geometry import normalize_capture
        except ImportError:
            from frame_geometry import normalize_capture
        normalized, transform = normalize_capture(image, (target_width, target_height))
        return normalized, transform['titleBarPixels']
    height, width = image.shape[:2]
    sample_height = min(90, max(1, height // 8))
    central = image[:sample_height, width // 10:width * 9 // 10]
    gray_rows = cv2.cvtColor(central, cv2.COLOR_BGR2GRAY).mean(axis=1)
    saturation_rows = cv2.cvtColor(central, cv2.COLOR_BGR2HSV)[:, :, 1].mean(axis=1)
    bright = (gray_rows > 210) & (saturation_rows < 28)
    title_bar = 0
    starts = np.where(bright[:min(12, len(bright))])[0]
    if len(starts):
        start, last_good, misses = int(starts[0]), int(starts[0]), 0
        for row in range(start, len(bright)):
            if bright[row]:
                last_good, misses = row, 0
            else:
                misses += 1
                if misses >= 4:
                    break
        candidate = last_good + 1
        if 18 <= candidate <= 70:
            title_bar = candidate
    image = image[title_bar:]
    height, width = image.shape[:2]
    target_aspect = target_width / target_height
    if width / max(1, height) > target_aspect:
        crop_width = round(height * target_aspect)
        left = max(0, (width - crop_width) // 2)
        image = image[:, left:left + crop_width]
    elif width / max(1, height) < target_aspect:
        crop_height = round(width / target_aspect)
        top = min(max(0, height - crop_height), max(0, round((height - crop_height) * .72)))
        image = image[top:top + crop_height]
    # Small captures (for example 648x380 recordings) contain only a few
    # pixels per Chinese stroke.  INTER_AREA is correct for downsampling but
    # averages those strokes away when enlarging.  Upsample them with
    # Lanczos, then apply a deliberately mild unsharp mask before the fixed
    # 1280x720 normalization.  Full-resolution screenshots keep the historical
    # AREA path and are therefore unaffected by this branch.
    source_height, source_width = image.shape[:2]
    if source_width < 1000 or source_height < 600:
        enlarged = cv2.resize(image, (target_width, target_height), interpolation=cv2.INTER_LANCZOS4)
        blur = cv2.GaussianBlur(enlarged, (0, 0), 0.65)
        return cv2.addWeighted(enlarged, 1.10, blur, -0.10, 0), title_bar
    return cv2.resize(image, (target_width, target_height), interpolation=cv2.INTER_AREA), title_bar

def preprocess_rec_tensor(crop, max_width=320):
    h, w = crop.shape[:2]
    target_w = max(32, min(max_width, int(np.ceil(48 * max(1.0, w / max(1, h))))))
    resized = cv2.resize(crop, (target_w, 48), interpolation=cv2.INTER_CUBIC)
    rgb = cv2.cvtColor(resized, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    rgb = (rgb - 0.5) / 0.5
    return np.transpose(rgb, (2, 0, 1)).astype(np.float32)


def preprocess_rec(crop, max_width=320):
    return preprocess_rec_tensor(crop, max_width)[None, ...]


def preprocess_rec_batch(crops, max_width=96):
    if not crops:
        return np.zeros((0, 3, 48, max(32, int(max_width))), dtype=np.float32)
    tensors = [preprocess_rec_tensor(crop, max_width) for crop in crops]
    # Keep one stable ONNX input shape for the hot path.  The recognition
    # model has dynamic width, but letting every tight Canny crop choose a
    # different batch width makes ONNX Runtime repeatedly prepare shape-
    # specific kernels.  Padding to the configured ceiling is neutral in the
    # normalized space and makes the warm process predictable.
    width = max(max_width, max(tensor.shape[2] for tensor in tensors))
    # PaddleOCR pads the normalized content with zeros.  Padding with -1
    # creates a synthetic black stripe and emits punctuation on short labels.
    batch = np.zeros((len(tensors), 3, 48, width), dtype=np.float32)
    for index, tensor in enumerate(tensors):
        batch[index, :, :, :tensor.shape[2]] = tensor
    return batch


def ctc_greedy_decode(output, keys=KEYS, blank_index=BLANK_INDEX):
    """Decode PaddleOCR logits using MAA's ``[blank] + keys`` table."""
    indices, probabilities = np.argmax(output, axis=1), np.max(output, axis=1)
    chars, confs, previous = [], [], -1
    for index, probability in zip(indices.tolist(), probabilities.tolist()):
        if index == blank_index or index == previous:
            previous = index
            continue
        previous = index
        key_index = index - 1 if index > blank_index else index
        if 0 <= key_index < len(keys):
            chars.append(keys[key_index])
            confs.append(float(probability))
    return "".join(chars), float(np.mean(confs) if confs else 0.0)


def _logsumexp(values):
    """Small allocation-free log-sum-exp helper used by constrained CTC."""
    values = np.asarray(values, dtype=np.float32)
    if values.size == 0:
        return -np.inf
    maximum = float(np.max(values))
    if not np.isfinite(maximum):
        return maximum
    return maximum + float(np.log(np.exp(values - maximum).sum()))


def ctc_lexicon_decode(output, lexicon, keys=KEYS, blank_index=BLANK_INDEX):
    """Score a small controlled vocabulary with a CTC forward pass.

    Greedy CTC is fast but can drop a low-contrast leading glyph (for example
    ``紧急`` in ``紧急作战``).  For map labels the runtime vocabulary is small
    and explicit, so a constrained forward score provides a deterministic
    second opinion without a beam-search explosion.  The model logits are
    never replaced by sample metadata; every candidate is scored against the
    same pixels and dictionary.  Returns ``(label, margin, score)``.
    """
    if output is None or len(output) == 0 or not lexicon:
        return "", 0.0, -np.inf
    logits = np.asarray(output, dtype=np.float32)
    if logits.ndim != 2:
        logits = logits.reshape((-1, logits.shape[-1]))
    # Stable log-softmax over the complete model alphabet.  Restricting the
    # dynamic program to dictionary characters still needs this denominator,
    # otherwise labels with many characters would be unfairly favoured.
    normalizer = np.max(logits, axis=1, keepdims=True)
    log_probs = logits - normalizer - np.log(np.exp(logits - normalizer).sum(axis=1, keepdims=True))
    key_indices = {}
    for index, key in enumerate(keys):
        if len(key) == 1 and key not in key_indices:
            key_indices[key] = index + 1 if index + 1 != blank_index else index + 2

    scored = []
    for raw_label in lexicon:
        label = str(raw_label)
        if not label:
            continue
        classes = [key_indices.get(char) for char in label]
        if any(value is None or value >= log_probs.shape[1] for value in classes):
            continue
        # Extended CTC sequence: blank, c1, blank, c2, ... blank.
        extended = [blank_index]
        for value in classes:
            extended.extend((int(value), blank_index))
        states = len(extended)
        alpha = np.full(states, -np.inf, dtype=np.float32)
        alpha[0] = log_probs[0, extended[0]]
        if states > 1:
            alpha[1] = log_probs[0, extended[1]]
        for timestep in range(1, log_probs.shape[0]):
            current = np.full(states, -np.inf, dtype=np.float32)
            for state, symbol in enumerate(extended):
                candidates = [alpha[state]]
                if state > 0:
                    candidates.append(alpha[state - 1])
                if (state > 1 and symbol != blank_index
                        and symbol != extended[state - 2]):
                    candidates.append(alpha[state - 2])
                current[state] = _logsumexp(candidates) + log_probs[timestep, symbol]
            alpha = current
        score = _logsumexp(alpha[-2:] if states > 1 else alpha)
        scored.append((float(score), label))
    if not scored:
        return "", 0.0, -np.inf
    scored.sort(reverse=True)
    margin = scored[0][0] - (scored[1][0] if len(scored) > 1 else -np.inf)
    return scored[0][1], float(margin), float(scored[0][0])

def digit_variants(crop):
    """Return robust variants for the glowing white AP counter.

    The game counter is a single high-contrast glyph over a purple/black glow;
    feeding the surrounding icon to the general DB detector makes PaddleOCR
    confidently decode punctuation.  Keep the original pixels, then add
    luminance-normalized and bright-ink masks.  All variants retain three
    channels because the MAA recognition model expects RGB input.
    """
    if crop is None or crop.size == 0:
        return []
    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)
    # CLAHE removes the broad purple glow while retaining the thin glyph.
    equalized = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(4, 4)).apply(gray)
    bright = cv2.threshold(equalized, 150, 255, cv2.THRESH_BINARY)[1]
    # A lower threshold is useful for dimmed captures; remove isolated noise
    # without eroding the narrow strokes of digits such as 1 and 6.
    soft = cv2.threshold(equalized, 105, 255, cv2.THRESH_BINARY)[1]
    variants = [crop, cv2.cvtColor(equalized, cv2.COLOR_GRAY2BGR),
                cv2.cvtColor(bright, cv2.COLOR_GRAY2BGR),
                cv2.cvtColor(soft, cv2.COLOR_GRAY2BGR)]
    # A fixed HUD ROI contains a large purple glow and a circular button.  A
    # second pass isolates the glyph itself so the CTC recognizer sees the
    # same compact text geometry as its training crops.
    for thresholded in (bright, soft, cv2.threshold(gray, 185, 255, cv2.THRESH_BINARY)[1]):
        contours, _ = cv2.findContours(thresholded, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        boxes = []
        for contour in contours:
            x, y, w, h = cv2.boundingRect(contour)
            area = cv2.contourArea(contour)
            if h >= max(12, int(crop.shape[0] * .22)) and w >= 5 and w <= crop.shape[1] * .75 and area >= 18:
                boxes.append((x, y, w, h, area))
        if not boxes:
            continue
        x, y, w, h, _ = max(boxes, key=lambda item: item[4])
        pad_x, pad_y = max(2, int(w * .20)), max(2, int(h * .16))
        x0, y0 = max(0, x - pad_x), max(0, y - pad_y)
        x1, y1 = min(crop.shape[1], x + w + pad_x), min(crop.shape[0], y + h + pad_y)
        glyph = thresholded[y0:y1, x0:x1]
        # Keep a modest landscape canvas: excessive side padding causes the
        # recognizer to emit blank/punctuation classes for a single glyph.
        gh, gw = glyph.shape[:2]
        target_h = max(48, int(round(gh * 1.5)))
        target_w = max(24, int(round(gw * target_h / max(1, gh))))
        glyph = cv2.resize(glyph, (target_w, target_h), interpolation=cv2.INTER_CUBIC)
        variants.append(cv2.cvtColor(glyph, cv2.COLOR_GRAY2BGR))
    return variants

def preprocess_det(crop):
    h, w = crop.shape[:2]
    scale = min(960.0 / max(h, w), 1.0)
    nh, nw = max(32, int(round(h * scale))), max(32, int(round(w * scale)))
    nh, nw = max(32, (nh // 32) * 32), max(32, (nw // 32) * 32)
    resized = cv2.resize(crop, (nw, nh), interpolation=cv2.INTER_LINEAR)
    rgb = cv2.cvtColor(resized, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    rgb = (rgb - np.array([0.485, .456, .406], dtype=np.float32)) / np.array([.229, .224, .225], dtype=np.float32)
    return np.transpose(rgb, (2, 0, 1))[None, ...].astype(np.float32), (w / nw, h / nh)

def box_score(bitmap, points):
    mask = np.zeros(bitmap.shape, dtype=np.uint8)
    cv2.fillPoly(mask, [np.asarray(points, dtype=np.int32)], 1)
    values = bitmap[mask == 1]
    return float(values.mean()) if values.size else 0.0

def detect_boxes(crop):
    """DB threshold/contours/score with a conservative unclip approximation."""
    if DET_SESSION is None or crop.size == 0: return []
    tensor, scale = preprocess_det(crop)
    bitmap = DET_SESSION.run(None, {DET_INPUT: tensor})[0][0, 0]
    binary = (bitmap > .30).astype(np.uint8) * 255
    contours, _ = cv2.findContours(binary, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    boxes = []
    for contour in contours:
        if cv2.contourArea(contour) < 4: continue
        points = cv2.boxPoints(cv2.minAreaRect(contour))
        score = box_score(bitmap, points)
        if score < .45: continue
        points[:, 0] *= scale[0]; points[:, 1] *= scale[1]
        x, y, w, h = cv2.boundingRect(np.round(points).astype(np.int32))
        if w < 3 or h < 3 or w * h > crop.shape[0] * crop.shape[1] * .9: continue
        px, py = max(1, int(w * .08)), max(1, int(h * .20))
        x, y = max(0, x - px), max(0, y - py)
        w, h = min(crop.shape[1] - x, w + 2 * px), min(crop.shape[0] - y, h + 2 * py)
        boxes.append({"x": x, "y": y, "width": w, "height": h, "score": round(score, 4)})
    boxes.sort(key=lambda b: (b["y"], b["x"]))
    kept = []
    for box in boxes:
        overlap = any(box["x"] < old["x"] + old["width"] * .8 and old["x"] < box["x"] + box["width"] * .8 and box["y"] < old["y"] + old["height"] * .8 and old["y"] < box["y"] + box["height"] * .8 for old in kept)
        if not overlap: kept.append(box)
    return kept[:8]

def recognize_crop(crop):
    output = REC_SESSION.run(None, {REC_INPUT: preprocess_rec(crop)})[0][0]
    return ctc_greedy_decode(output)


def recognize_crops_batch(crops, max_width=96):
    if not crops:
        return []
    # The production path deliberately uses one stable 96px batch.  An
    # optional width-bucket path is provided for deployments where labels are
    # much narrower: ONNX then avoids computing padded columns that contain
    # no pixels.  Bucketing is opt-in because several Session.run calls can
    # otherwise cost more than the saved FLOPs on small batches.
    try:
        dynamic_width = bool(int(os.environ.get("LCB_OCR_DYNAMIC_WIDTH", "0")))
    except ValueError:
        dynamic_width = False
    if dynamic_width and len(crops) >= 8:
        buckets = {}
        for index, crop in enumerate(crops):
            h, w = crop.shape[:2] if crop is not None and crop.size else (48, 96)
            estimated = int(np.ceil(48 * max(1.0, w / max(1, h))))
            # Keep a small set of stable shapes; the lower bound avoids
            # pathological tiny tensors for one-character labels.
            width = max(48, min(max_width, int(np.ceil(estimated / 16.0) * 16)))
            buckets.setdefault(width, []).append((index, crop))
        # Only split when it actually removes at least one full bucket of
        # padding.  Otherwise the single call has lower dispatch overhead.
        if len(buckets) > 1 and min(buckets) < max_width:
            decoded = [None] * len(crops)
            for width, entries in sorted(buckets.items()):
                values = REC_SESSION.run(
                    None, {REC_INPUT: preprocess_rec_batch(
                        [crop for _, crop in entries], width)})[0]
                for (index, _), item in zip(entries, values):
                    decoded[index] = ctc_greedy_decode(item)
            return decoded
    # A dynamic batch dimension is another source of shape-specialisation
    # churn in ONNX Runtime.  On long-running monitors the candidate count
    # changes as nodes appear/disappear, and one large ``Session.run`` per
    # frame can then accumulate a sizeable tail latency.  An optional
    # micro-batch keeps the hot input shape stable (normally 16×3×48×96)
    # while preserving the caller's order.  The final chunk is padded with a
    # neutral blank crop and its synthetic outputs are discarded.  It is
    # opt-in for backwards compatibility; deployments should enable it only
    # after measuring on their CPU/ORT build (``LCB_OCR_MICROBATCH=16``).
    try:
        microbatch = max(0, int(os.environ.get("LCB_OCR_MICROBATCH", "0")))
    except ValueError:
        microbatch = 0
    if microbatch > 0 and len(crops) > microbatch:
        blank = np.zeros((48, 96, 3), dtype=np.uint8)
        decoded = []
        for start in range(0, len(crops), microbatch):
            original = crops[start:start + microbatch]
            chunk = list(original)
            if len(chunk) < microbatch:
                chunk.extend([blank] * (microbatch - len(chunk)))
            output = REC_SESSION.run(
                None, {REC_INPUT: preprocess_rec_batch(chunk, max_width)})[0]
            decoded.extend(ctc_greedy_decode(item) for item in output[:len(original)])
        return decoded
    output = REC_SESSION.run(None, {REC_INPUT: preprocess_rec_batch(crops, max_width)})[0]
    return [ctc_greedy_decode(item) for item in output]


def recognize_crops_batch_constrained(crops, lexicon, max_width=96):
    """Return greedy OCR plus a lexicon-constrained CTC opinion.

    This intentionally shares one ONNX invocation with the primary path.  It
    is used for node labels only; generic OCR callers keep the historical
    ``recognize_crops_batch`` tuple contract unchanged.
    """
    if not crops:
        return []
    output = REC_SESSION.run(None, {REC_INPUT: preprocess_rec_batch(crops, max_width)})[0]
    values = []
    # Constrained CTC is a CPU-side dynamic program over every vocabulary
    # label.  Most fixed-grid labels are already exact, high-confidence MAA
    # decodes; running the DP for those cells only adds latency and cannot
    # change the decision.  Keep it for non-exact or weak outputs where it
    # can recover a dropped leading glyph/ambiguous suffix.
    lexical = {str(label) for label in (lexicon or [])}
    for item in output:
        greedy_text, confidence = ctc_greedy_decode(item)
        if greedy_text in lexical and confidence >= .78:
            constrained, margin, score = greedy_text, 1.0, 0.0
        else:
            constrained, margin, score = ctc_lexicon_decode(item, lexicon)
        values.append((greedy_text, confidence, constrained, margin, score))
    return values


def label_band_edges(edge):
    """Separate a horizontal glyph band from thin vertical roads in the ROI."""
    if os.environ.get('LCB_OCR_LABEL_BAND', '1') == '0' or not edge.size:
        return edge
    counts = np.count_nonzero(edge, axis=1)
    active = (counts >= max(5, round(edge.shape[1]*.035))).astype(np.uint8)
    active = cv2.morphologyEx(active[:, None], cv2.MORPH_CLOSE,
                              np.ones((3, 1), np.uint8)).ravel()
    boundaries = np.flatnonzero(np.diff(np.r_[0, active, 0]))
    spans = [(int(a), int(b)) for a, b in zip(boundaries[::2], boundaries[1::2])
             if b-a >= 4]
    if not spans:
        return edge
    a, b = max(spans, key=lambda p: float(np.sum(counts[p[0]:p[1]])))
    selected = np.zeros_like(edge)
    selected[max(0, a-2):min(edge.shape[0], b+2)] = edge[max(0, a-2):min(edge.shape[0], b+2)]
    return selected


def tight_text_crop(crop, mode="canny-tight"):
    """Locate compact map-label ink, retaining the original colour pixels."""
    if crop is None or crop.size == 0:
        return crop
    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    if mode == "white-tight":
        saturation = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)[:, :, 1]
        ink = ((gray > 105) & (saturation < 170)).astype(np.uint8) * 255
    else:
        low, high = (35, 105) if mode == "canny-tight-standard" else (50, 150)
        illumination_scale = float(np.clip(np.percentile(gray, 90) / 95.0, .65, 1.20))
        ink = cv2.Canny(cv2.GaussianBlur(gray, (3, 3), 0),
                        round(low * illumination_scale), round(high * illumination_scale))
    joined = cv2.dilate(label_band_edges(ink), _KERNEL_DILATE_3X2, iterations=1)
    contours, _ = cv2.findContours(joined, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    boxes = [cv2.boundingRect(contour) for contour in contours]
    boxes = [box for box in boxes if box[2] >= 2 and box[3] >= 3 and box[2] * box[3] >= 8]
    if not boxes:
        return crop
    x0 = max(0, min(box[0] for box in boxes) - 2)
    y0 = max(0, min(box[1] for box in boxes) - 2)
    x1 = min(crop.shape[1], max(box[0] + box[2] for box in boxes) + 3)
    y1 = min(crop.shape[0], max(box[1] + box[3] for box in boxes) + 3)
    return crop[y0:y1, x0:x1] if x1 - x0 >= 8 and y1 - y0 >= 6 else crop


def high_resolution_text_crop(crop):
    """Upsample only an already-localized label for ambiguity recovery.

    The primary path deliberately keeps the native crop and a fixed 96px
    batch shape.  This branch is reserved for uncertain labels, where a
    cubic 1.25x resize restores thin Chinese strokes before the second OCR
    pass without over-smoothing the small Chinese glyphs.  A 1.5x scale can
    still be selected with ``LCB_OCR_FALLBACK_SCALE=1.5`` for hardware or
    captures where the larger view is demonstrably better.  It is never used
    for blank/pre-filtered cells.
    """
    tight = tight_text_crop(crop, "canny-tight-standard")
    if tight is None or tight.size == 0:
        return tight
    try:
        scale = float(os.environ.get("LCB_OCR_FALLBACK_SCALE", "1.25"))
    except ValueError:
        scale = 1.25
    scale = float(np.clip(scale, 1.1, 2.0))
    return cv2.resize(tight, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)


def hybrid_text_crop(crop):
    """Localize faint labels from complementary edge and ink evidence.

    Canny is excellent at rejecting the animated glow, but a low-contrast
    glyph can lose one or more strokes before it reaches the edge map.  This
    fallback keeps Canny edges and adds a local bright-ink/top-hat mask.  It
    is deliberately restricted to an already selected node text band; it is
    not a global threshold and never participates in empty-cell detection.
    """
    if crop is None or crop.size == 0:
        return crop
    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)
    scale = float(np.clip(np.percentile(gray, 90) / 95.0, .65, 1.20))
    edges = cv2.Canny(cv2.GaussianBlur(gray, (3, 3), 0),
                      round(40 * scale), round(120 * scale))
    # Top-hat isolates small light glyph strokes from the smooth background
    # glow. The percentile is local to this ROI, so global illumination drift
    # does not require a new fixed threshold.
    top_hat = cv2.morphologyEx(gray, cv2.MORPH_TOPHAT, _KERNEL_TOPHAT_9X5)
    top_threshold = max(8, int(np.percentile(top_hat, 78)))
    bright = ((top_hat >= top_threshold) & (hsv[:, :, 1] < 190)).astype(np.uint8) * 255
    # Keep the bright mask conservative: isolated particles are removed while
    # adjacent Chinese strokes are joined into one text band.
    ink = cv2.bitwise_or(edges, bright)
    ink = cv2.morphologyEx(ink, cv2.MORPH_CLOSE, _KERNEL_CLOSE_3X2)
    joined = cv2.dilate(ink, _KERNEL_DILATE_3X2, iterations=1)
    contours, _ = cv2.findContours(joined, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    boxes = [cv2.boundingRect(contour) for contour in contours]
    boxes = [box for box in boxes if box[2] >= 2 and box[3] >= 3 and box[2] * box[3] >= 8]
    if not boxes:
        return crop
    x0 = max(0, min(box[0] for box in boxes) - 2)
    y0 = max(0, min(box[1] for box in boxes) - 2)
    x1 = min(crop.shape[1], max(box[0] + box[2] for box in boxes) + 3)
    y1 = min(crop.shape[0], max(box[1] + box[3] for box in boxes) + 3)
    if x1 - x0 < 8 or y1 - y0 < 6:
        return crop
    return cv2.resize(crop[y0:y1, x0:x1], None, fx=1.5, fy=1.5,
                      interpolation=cv2.INTER_CUBIC)


def normalized_text_crop(crop):
    """Make a second OCR view that suppresses glow/illumination drift.

    This is deliberately applied only to an already localized, uncertain
    label.  CLAHE is run on luminance while the chroma channels are retained,
    so PaddleOCR still receives a natural three-channel image rather than a
    synthetic binary edge map.
    """
    tight = tight_text_crop(crop, "white-tight")
    if tight is None or tight.size == 0:
        return tight
    lab = cv2.cvtColor(tight, cv2.COLOR_BGR2LAB)
    lab[:, :, 0] = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(4, 4)).apply(lab[:, :, 0])
    normalized = cv2.cvtColor(lab, cv2.COLOR_LAB2BGR)
    return cv2.resize(normalized, None, fx=1.5, fy=1.5, interpolation=cv2.INTER_CUBIC)


def enhanced_text_crop(crop):
    """Build a stroke-preserving OCR view for the hardest node labels.

    The regular Canny-tight view is intentionally conservative and the
    luminance-normalised view can still lose thin Chinese strokes after the
    1280x720 frame normalisation.  This view keeps the complete tight crop,
    applies local-contrast enhancement in Lab luminance, removes the smooth
    map glow with a low-frequency residual, then performs a 2x Lanczos
    upsample followed by a mild unsharp mask.  It is only scheduled for
    rejected/very-low-confidence labels, so the normal one-batch path is
    unchanged.  No filename, annotation or persistent result is consulted.
    """
    if crop is None or crop.size == 0:
        return crop
    tight = tight_text_crop(crop, "canny-tight-standard")
    if tight is None or tight.size == 0:
        return tight
    lab = cv2.cvtColor(tight, cv2.COLOR_BGR2LAB)
    luminance = lab[:, :, 0]
    # Local equalisation is robust to the purple/grey glow around map labels.
    luminance = cv2.createCLAHE(clipLimit=2.2, tileGridSize=(4, 4)).apply(luminance)
    # Remove only broad illumination; preserving the original local stroke
    # polarity is important for the MAA CTC model.
    sigma = max(1.0, min(4.0, min(luminance.shape[:2]) / 10.0))
    background = cv2.GaussianBlur(luminance, (0, 0), sigmaX=sigma)
    residual = cv2.addWeighted(luminance, 1.35, background, -0.35, 32.0)
    residual = np.clip(residual, 0, 255).astype(np.uint8)
    # Put enhanced luminance back into a natural three-channel Lab image so
    # the recognizer receives the same RGB tensor layout as other views.
    lab[:, :, 0] = residual
    enhanced = cv2.cvtColor(lab, cv2.COLOR_LAB2BGR)
    upsampled = cv2.resize(enhanced, None, fx=2.0, fy=2.0,
                           interpolation=cv2.INTER_LANCZOS4)
    blur = cv2.GaussianBlur(upsampled, (0, 0), 0.8)
    return cv2.addWeighted(upsampled, 1.18, blur, -0.18, 0)


def wide_context_text_crop(crop):
    """Keep the complete fixed-grid label for short/suffix OCR results.

    Canny tightening is intentionally aggressive and can discard a faint
    leading glyph (for example ``紧急`` in ``紧急作战``) while retaining the
    high-contrast suffix.  This fallback keeps the complete text band, applies
    luminance equalisation only, and upsamples it once.  It is used only for
    lexically ambiguous short results, never for every node.
    """
    if crop is None or crop.size == 0:
        return crop
    lab = cv2.cvtColor(crop, cv2.COLOR_BGR2LAB)
    lab[:, :, 0] = cv2.createCLAHE(clipLimit=1.6, tileGridSize=(4, 4)).apply(lab[:, :, 0])
    normalized = cv2.cvtColor(lab, cv2.COLOR_LAB2BGR)
    return cv2.resize(normalized, None, fx=1.5, fy=1.5, interpolation=cv2.INTER_CUBIC)


def needs_wide_context(result, lexicon):
    """Return true when a compact OCR result is only a suffix of known labels."""
    raw = re.sub(r"[^\u3400-\u9fffA-Za-z0-9]", "", str(result.get("raw", "")))
    nearest = re.sub(r"[^\u3400-\u9fffA-Za-z0-9]", "", str(result.get("nearest", "")))
    prediction = str(result.get("prediction", ""))
    if len(raw) < 2 and prediction == "空节点":
        return False
    # A short exact result such as ``作战`` is not sufficient to distinguish
    # 紧急作战/不期而遇作战.  Ask a wider crop to recover the prefix.
    suffix = nearest if len(nearest) >= 2 else raw
    for label in lexicon:
        normalized = re.sub(r"[^\u3400-\u9fffA-Za-z0-9]", "", str(label))
        if len(normalized) >= len(suffix) + 2 and suffix and normalized.endswith(suffix):
            return True
    return prediction in {"作战", "战斗"}


def should_review_wide_context(result, evidence, lexicon):
    """Combine lexical suffix ambiguity with measured label width."""
    needs_wide = needs_wide_context(result, lexicon)
    if (result.get("prediction") == "作战"
            and evidence.get("horizontalSpan", 0) < 65):
        return False
    return needs_wide


def node_text_evidence(crop, normalize_scale=True):
    """Return cheap, conservative evidence that a node label contains text."""
    if crop is None or crop.size == 0:
        return {"hasText": False, "edgePixels": 0, "whitePixels": 0,
                "adaptivePixels": 0, "adaptiveSpan": 0,
                "componentCount": 0, "horizontalSpan": 0, "tightBounds": None}
    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)
    illumination_scale = float(np.clip(np.percentile(gray, 90) / 95.0, .65, 1.20))
    edge = cv2.Canny(cv2.GaussianBlur(gray, (3, 3), 0),
                     round(50 * illumination_scale), round(150 * illumination_scale))
    edge_pixels = int(np.count_nonzero(edge))
    white_threshold = round(105 * illumination_scale)
    white_pixels = int(np.count_nonzero((gray > white_threshold) & (hsv[:, :, 1] < 170)))
    # A faint label can have no stable Canny edge after a low-resolution
    # capture, even though its strokes remain locally brighter than the glow
    # behind them.  Measure a small-scale luminance residual as a second,
    # purely pixel-based cue.  The background is intentionally blurred over a
    # larger kernel than the glyph strokes; using a percentile-derived floor
    # keeps the test invariant to global brightness without introducing a
    # per-sample prior.  This branch is only an *OR* recovery for evidence; it
    # never chooses a semantic label and therefore cannot turn OCR into a
    # filename/annotation lookup.
    try:
        # Keep the residual gate opt-in until a separate capture set proves
        # that its extra candidates recover real labels.  On the current
        # development set it mainly turns animated particles into candidates,
        # increasing OCR work without changing semantic accuracy.
        adaptive_enabled = bool(int(os.environ.get("LCB_OCR_ADAPTIVE_EVIDENCE", "0")))
    except ValueError:
        adaptive_enabled = True
    adaptive_count = adaptive_span = 0
    adaptive_boxes = []
    # Most empty cells have no local ink at all.  Avoid the Gaussian/contour
    # work for those cells; only borderline ROIs with a small amount of edge
    # or bright-pixel evidence need the residual recovery.  This keeps the
    # safety net cheap on dense maps while still covering dim labels.
    adaptive_candidate = edge_pixels >= 20 or white_pixels >= 5
    if adaptive_enabled and adaptive_candidate:
        background = cv2.GaussianBlur(gray, (0, 0), sigmaX=2.2)
        residual = gray.astype(np.int16) - background.astype(np.int16)
        residual_floor = max(5, int(np.percentile(residual, 82)))
        adaptive_mask = ((residual >= residual_floor) & (hsv[:, :, 1] < 205)).astype(np.uint8) * 255
        adaptive_mask = cv2.morphologyEx(adaptive_mask, cv2.MORPH_OPEN,
                                         _KERNEL_CLOSE_3X2, iterations=1)
        adaptive_count = int(np.count_nonzero(adaptive_mask))
        adaptive_contours, _ = cv2.findContours(adaptive_mask, cv2.RETR_EXTERNAL,
                                                cv2.CHAIN_APPROX_SIMPLE)
        adaptive_boxes = [cv2.boundingRect(contour) for contour in adaptive_contours]
        adaptive_boxes = [box for box in adaptive_boxes
                          if box[2] >= 2 and box[3] >= 2 and box[2] * box[3] >= 5]
        adaptive_span = ((max(box[0] + box[2] for box in adaptive_boxes)
                          - min(box[0] for box in adaptive_boxes))
                         if adaptive_boxes else 0)
    joined = cv2.dilate(label_band_edges(edge), _KERNEL_DILATE_3X2)
    contours, _ = cv2.findContours(joined, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    boxes = [cv2.boundingRect(contour) for contour in contours]
    boxes = [box for box in boxes if box[2] >= 2 and box[3] >= 3 and box[2] * box[3] >= 8]
    span = (max(box[0] + box[2] for box in boxes) - min(box[0] for box in boxes)) if boxes else 0
    # These bounds sit below the weakest observed Chinese label. The rule is
    # deliberately conjunctive: one strong particle/glow cue cannot turn an
    # otherwise blank label band into an OCR candidate.
    strong_edges = edge_pixels >= 100 and white_pixels >= 15 and len(boxes) >= 1 and span >= 20
    # Require both a meaningful horizontal run and either enough residual ink
    # or a modest amount of edge/bright evidence.  This rejects isolated
    # particles while recovering dim two-/three-glyph labels whose Canny map
    # is fragmented.
    adaptive_recovery = (adaptive_count >= 22 and adaptive_span >= 18
                         and len(adaptive_boxes) >= 1
                         and (edge_pixels >= 35 or white_pixels >= 8))
    has_text = bool(strong_edges or adaptive_recovery)
    tight_bounds = None
    if boxes:
        x0 = max(0, min(box[0] for box in boxes) - 2)
        y0 = max(0, min(box[1] for box in boxes) - 2)
        x1 = min(crop.shape[1], max(box[0] + box[2] for box in boxes) + 3)
        y1 = min(crop.shape[0], max(box[1] + box[3] for box in boxes) + 3)
        if x1 - x0 >= 8 and y1 - y0 >= 6:
            tight_bounds = [int(x0), int(y0), int(x1), int(y1)]
    scale_recovered = False
    # Evidence thresholds describe a canonical label band, not physical screen
    # pixels. Recheck small bands at canonical size, preserving source bounds
    # for visualization and actual OCR crops.
    if normalize_scale and crop.shape[0] < 34 and not has_text and tight_bounds:
        enlarged = cv2.resize(crop, (round(crop.shape[1]*36/crop.shape[0]),36), interpolation=cv2.INTER_CUBIC)
        scale_recovered = node_text_evidence(enlarged, normalize_scale=False)['hasText']
        has_text = bool(scale_recovered)
    return {"hasText": has_text, "scaleRecovered": scale_recovered, "edgePixels": edge_pixels, "whitePixels": white_pixels,
            "adaptivePixels": adaptive_count, "adaptiveSpan": adaptive_span,
            "componentCount": len(boxes), "horizontalSpan": span,
            "tightBounds": tight_bounds}

def decode_digit_output(output):
    """CTC decode while restricting each timestep to 0-9 or blank.

    The MAA dictionary is multilingual and the glowing AP glyph often makes
    punctuation logits win the unrestricted argmax.  Restricting the argmax
    to the ten digit classes preserves the recognizer's learned strokes while
    eliminating that systematic failure mode.
    """
    allowed = [BLANK_INDEX] + [index for index in DIGIT_INDICES if index < output.shape[1]]
    logits = output[:, allowed]
    positions = np.argmax(logits, axis=1)
    probabilities = np.max(logits, axis=1)
    chars, confs, previous = [], [], -1
    for position, probability in zip(positions.tolist(), probabilities.tolist()):
        index = allowed[position]
        if index == BLANK_INDEX or index == previous:
            previous = index
            continue
        previous = index
        chars.append(DIGIT_INDICES[index])
        confs.append(float(probability))
    return "".join(chars), float(np.mean(confs) if confs else 0.0)


def recognize_digit_crop(crop):
    output = REC_SESSION.run(None, {REC_INPUT: preprocess_rec(crop)})[0][0]
    return decode_digit_output(output)

def recognize_classical_digit(crop):
    """Recognize the single high-contrast AP glyph without OCR language priors.

    This is intentionally a small shape classifier: adaptive bright-ink
    segmentation, connected-component selection, then normalized row/column
    projections.  It handles the fixed game's seven-segment-like font while
    ignoring the adjacent circular icon and purple glow.
    """
    if crop is None or crop.size == 0:
        return "", 0.0, None
    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)
    best = None
    for threshold in (175, 190, 205):
        # White ink is low-chroma; restricting saturation suppresses the
        # nearby purple action icon without relying on its area.
        mask = ((gray >= threshold) & (hsv[:, :, 1] < 107)).astype(np.uint8)
        count, labels, stats, _ = cv2.connectedComponentsWithStats(mask, 8)
        for label in range(1, count):
            x, y, w, h, area = stats[label].tolist()
            if h < max(18, int(crop.shape[0] * .22)) or h > crop.shape[0] * .95:
                continue
            if w < 5 or w > crop.shape[1] * .72 or area < 35:
                continue
            # The numeral is in the central/right portion of the action
            # counter crop. Reject left HUD labels and edge particles.
            if x < crop.shape[1] * .25 or x > crop.shape[1] * .84:
                continue
            if y < crop.shape[0] * .05 or y > crop.shape[0] * .80:
                continue
            # Prefer the tall, compact glyph; the HUD button is wide/short or
            # much larger and is rejected by these bounds.
            compact = area / max(1, w * h)
            score = area + h * 5 - abs(w / max(1, h) - .62) * 120
            item = (score, x, y, w, h, area, compact, mask[y:y+h, x:x+w])
            if best is None or item[0] > best[0]:
                best = item
    if best is None:
        return "", 0.0, None
    _, x, y, w, h, area, compact, glyph = best
    normalized = cv2.resize(glyph, (24, 32), interpolation=cv2.INTER_NEAREST).astype(np.float32)
    top = float(normalized[:7].mean()); middle = float(normalized[10:20].mean()); bottom = float(normalized[22:].mean())
    left = float(normalized[:, :8].mean()); right = float(normalized[:, 16:].mean())
    contours, hierarchy = cv2.findContours(glyph, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    holes = sum(1 for item in hierarchy[0] if item[3] >= 0) if hierarchy is not None else 0
    row_peaks = glyph.mean(axis=1)
    crossbar = bool(np.any(row_peaks[int(h * .42):max(1, int(h * .72))] > .62))
    ratio = w / max(1, h)
    value = None
    # The AP font's stable shape cues: 7 has a heavy top and sparse diagonal;
    # 4 has a central crossbar; 6 has a filled lower bowl.
    if ratio < .42:
        value = 1
    elif holes >= 2 and bottom > .18:
        value = 8
    elif holes == 1 and crossbar:
        value = 4
    elif top > .34 and middle < .27 and right > left * 1.20 and ratio < .67:
        value = 7
    elif bottom > .20 and middle > .28 and left > .22:
        value = 6
    elif middle > .34 and top < .30 and left > right * .95:
        value = 4
    elif top > .40 and middle > .28 and bottom > .20:
        value = 8
    confidence = .86 if value is not None else .0
    return (str(value) if value is not None else ""), confidence, {"x": x, "y": y, "width": w, "height": h, "top": top, "middle": middle, "bottom": bottom, "left": left, "right": right}

def recognize_one(image, item):
    roi = item.get("roi") or {}
    x, y = max(0, int(round(roi.get("x", 0)))), max(0, int(round(roi.get("y", 0))))
    w, h = max(1, int(round(roi.get("width", 1)))), max(1, int(round(roi.get("height", 1))))
    crop = image[y:min(image.shape[0], y + h), x:min(image.shape[1], x + w)]
    if crop.size == 0: return {"id": item.get("id", ""), "text": "", "confidence": 0., "roi": roi, "boxes": [], "detected": False}
    boxes = [] if item.get("withoutDet", False) else detect_boxes(crop)
    pieces = [(crop, None)] if not boxes else [(crop[b["y"]:b["y"] + b["height"], b["x"]:b["x"] + b["width"]], b) for b in boxes]
    pieces = [(piece, box) for piece, box in pieces if piece.size]
    digit_only = bool(item.get("digitOnly", False))
    # AP OCR is run on several inexpensive image variants.  Pick a result
    # containing only one/two ASCII digits; punctuation and Chinese text are
    # never allowed to overwrite the numeric fallback.
    decoded = []
    for piece, box in pieces:
        variants = digit_variants(piece) if digit_only else [piece]
        for variant_index, variant in enumerate(variants):
            if digit_only:
                classical, classical_confidence, classical_raw = recognize_classical_digit(variant)
                if classical:
                    decoded.append({"text": classical, "rawText": classical, "confidence": classical_confidence, "variant": variant_index, "box": box, "method": "classical-shape", "raw": classical_raw})
            text, confidence = recognize_digit_crop(variant) if digit_only else recognize_crop(variant)
            filtered = "".join(ch for ch in text if ch in "0123456789")
            decoded.append({"text": filtered if digit_only else text, "rawText": text, "confidence": confidence, "variant": variant_index, "box": box, "method": "paddle-ctc"})
    valid = [part for part in decoded if (not digit_only or len(part["text"]) in (1, 2))]
    chosen = max(valid or decoded, key=lambda part: (part["confidence"], len(part["text"]) > 0), default={"text": "", "rawText": "", "confidence": 0.})
    return {"id": item.get("id", ""), "text": chosen.get("text", ""), "rawText": chosen.get("rawText", ""), "confidence": float(chosen.get("confidence", 0.)), "roi": roi, "boxes": boxes, "detected": bool(boxes), "variant": chosen.get("variant"), "method": chosen.get("method"), "candidates": [{"text": part["text"], "rawText": part["rawText"], "confidence": part["confidence"], "variant": part.get("variant"), "method": part.get("method")} for part in decoded] if digit_only else []}


def crop_region(image, item):
    roi = item.get("roi") or {}
    x, y = max(0, int(round(roi.get("x", 0)))), max(0, int(round(roi.get("y", 0))))
    w, h = max(1, int(round(roi.get("width", 1)))), max(1, int(round(roi.get("height", 1))))
    return image[y:min(image.shape[0], y + h), x:min(image.shape[1], x + w)]


def crop_region_expanded(image, item, left=12, right=4):
    """Expand a fixed text band for prefix/suffix ambiguity review only."""
    roi = item.get("roi") or {}
    x = max(0, int(round(roi.get("x", 0))) - left)
    y = max(0, int(round(roi.get("y", 0))))
    right_edge = min(image.shape[1], int(round(roi.get("x", 0) + roi.get("width", 1))) + right)
    bottom = min(image.shape[0], y + max(1, int(round(roi.get("height", 1)))))
    return image[y:bottom, x:right_edge]


def recognize_direct_batch(image, items, max_width):
    crops = []
    for item in items:
        crop = crop_region(image, item)
        mode = item.get("preprocess", "canny-tight")
        if mode in {"canny-tight", "canny-tight-standard", "white-tight"}:
            crop = tight_text_crop(crop, mode)
        crops.append(crop)
    decoded = recognize_crops_batch(crops, max_width=max_width)
    return [{"id": item.get("id", ""), "text": text, "rawText": text,
             "confidence": float(confidence), "roi": item.get("roi") or {},
             "boxes": [], "detected": bool(text), "variant": 0,
             "method": f"paddle-ctc-batch-{item.get('preprocess', 'canny-tight')}",
             "candidates": []}
            for item, (text, confidence) in zip(items, decoded)]


def recognize_node_semantics_batch(image, items, max_width, lexicon, low_resolution=False,
                                   original_image=None, frame_transform=None, source_mode='off', icon_context=None):
    """Fast primary batch followed by a small ambiguity-only OCR batch."""
    started = time.perf_counter()
    source_crops = [crop_region(image, item) for item in items]
    # These operations are independent and operate on tiny ROIs. A small
    # worker pool hides Python dispatch while keeping the ONNX session itself
    # strictly batched and single-owner.
    try:
        configured_prep_workers = int(os.environ.get("LCB_OCR_PREP_WORKERS", "1"))
    except ValueError:
        configured_prep_workers = 1
    prep_workers = min(max(1, configured_prep_workers), max(1, len(source_crops)))

    def preprocess_map(function, values):
        values = list(values)
        if prep_workers == 1:
            return [function(value) for value in values]
        with ThreadPoolExecutor(max_workers=prep_workers) as pool:
            return list(pool.map(function, values))

    evidence = preprocess_map(node_text_evidence, source_crops)
    source_bounds = [None] * len(items)
    original_primary = {}
    if original_image is not None and frame_transform and source_mode != 'off':
        try:
            from .frame_geometry import source_crop
        except ImportError:
            from frame_geometry import source_crop
        for index, item in enumerate(items):
            # Keep evidence and fallback heuristics in the established frame
            # space; only the model's primary pixels come from the source.
            crop, bounds = source_crop(original_image, item['roi'], frame_transform['frameToSource'],
                                       evidence[index].get('tightBounds'))
            if source_mode == 'retight':
                full_crop, full_bounds = source_crop(original_image, item['roi'], frame_transform['frameToSource'])
                if full_crop.size and full_crop.shape[0] > source_crops[index].shape[0]*1.05:
                    original_evidence = node_text_evidence(full_crop)
                    tight = original_evidence.get('tightBounds')
                    if original_evidence['hasText'] and tight:
                        x0, y0, x1, y1 = tight
                        crop = full_crop[y0:y1, x0:x1]
                        bounds = [full_bounds[0]+x0, full_bounds[1]+y0,
                                  full_bounds[0]+x1, full_bounds[1]+y1]
                        sx, sy = np.asarray(frame_transform['frameToSource'])[[0,1],[0,1]]
                        rx = (full_bounds[0]-frame_transform['frameToSource'][0][2])/sx-item['roi']['x']
                        ry = (full_bounds[1]-frame_transform['frameToSource'][1][2])/sy-item['roi']['y']
                        evidence[index] = {**evidence[index], 'hasText': True,
                            'sourceRecovered': not evidence[index]['hasText'],
                            'horizontalSpan': original_evidence['horizontalSpan']/sx,
                            'tightBounds': [max(0, int(np.floor(rx+x0/sx))),
                                            max(0, int(np.floor(ry+y0/sy))),
                                            min(source_crops[index].shape[1], int(np.ceil(rx+x1/sx))),
                                            min(source_crops[index].shape[0], int(np.ceil(ry+y1/sy)))]}
            if crop.size:
                original_primary[index] = crop
                source_bounds[index] = bounds
    candidate_indices = [index for index, value in enumerate(evidence) if value["hasText"]]
    candidate_set = set(candidate_indices)
    primary = [{"raw": "", "prediction": "空节点", "nearest": "空节点",
                "similarity": 1.0, "margin": 1.0, "confidence": 1.0,
                "accepted": True, "runnerUp": None, "exact": False}
               for _ in items]
    def primary_crop(index):
        if index in original_primary:
            return original_primary[index]
        bounds = evidence[index].get("tightBounds")
        if not bounds:
            return enhanced_text_crop(source_crops[index]) if low_resolution else source_crops[index]
        x0, y0, x1, y1 = bounds
        crop = source_crops[index][y0:y1, x0:x1]
        # Low-resolution recordings benefit from a stroke-preserving local
        # enhancement before the CTC resize.  Keep this scoped to the small
        # candidate crop; full-resolution frames retain the faster validated
        # Canny-tight colour path.
        return enhanced_text_crop(crop) if low_resolution else crop

    primary_crops = preprocess_map(primary_crop, candidate_indices)
    # Keep the hot path to one MAA batch.  Constrained CTC is a useful
    # structural fallback, but running its Python forward program for every
    # label would dominate latency.  First resolve greedy output, then rerun
    # only weak/ambiguous crops (normally a small minority) through the
    # constrained scorer.  High-confidence exact labels therefore pay zero
    # additional inference or DP cost.
    primary_decoded = recognize_crops_batch(primary_crops, max_width=max_width)
    weak_local = []
    for local_index, (index, (text, confidence)) in enumerate(
            zip(candidate_indices, primary_decoded)):
        greedy = resolve_node_text(text, confidence, lexicon)
        primary[index] = {**greedy, "ctcLexicon": None, "ctcMargin": 0.0,
                          "ctcScore": None, "greedy": greedy}
        if (not greedy.get("accepted") or greedy.get("prediction") == "未知节点"
                or greedy.get("margin", 0.0) < .10 or greedy.get("confidence", 0.0) < .80):
            weak_local.append(local_index)
    # Disabled by default in the real-time path: on CPU the second ONNX call
    # costs more than the tiny dynamic program saves.  Enable explicitly for
    # offline accuracy experiments or very small candidate sets.
    try:
        lexicon_ctc_enabled = bool(int(os.environ.get("LCB_OCR_LEXICON_CTC", "0")))
    except ValueError:
        lexicon_ctc_enabled = False
    if weak_local and lexicon_ctc_enabled:
        constrained_values = recognize_crops_batch_constrained(
            [primary_crops[index] for index in weak_local], lexicon,
            max_width=max_width)
        for local_index, value in zip(weak_local, constrained_values):
            index = candidate_indices[local_index]
            text, confidence, constrained, ctc_margin, ctc_score = value
            greedy = primary[index]
            constrained_result = resolve_node_text(constrained, confidence, lexicon)
            use_constrained = (constrained_result.get("accepted") and
                               constrained_result.get("prediction") != "空节点" and
                               ctc_margin >= 0.35 and
                               (not greedy.get("accepted") or
                                greedy.get("prediction") == "未知节点" or
                                constrained_result.get("prediction") != greedy.get("prediction")))
            primary[index] = ({**constrained_result, "raw": text,
                               "ctcLexicon": constrained,
                               "ctcMargin": round(float(ctc_margin), 4),
                               "ctcScore": round(float(ctc_score), 4),
                               "greedy": greedy,
                               "decision": "ctc-lexicon"}
                              if use_constrained else
                              {**greedy, "ctcLexicon": constrained,
                               "ctcMargin": round(float(ctc_margin), 4),
                               "ctcScore": round(float(ctc_score), 4)})
    # A low-confidence accepted result is still a useful candidate, but thin
    # strokes can be lost after the 1280x720 normalization.  Send only those
    # borderline labels through the more expensive high-resolution branch;
    # this keeps ordinary frames on one model invocation.
    # Cache the lexical suffix check for this batch; fallback crop creation
    # must not rescan the controlled vocabulary for every view.
    wide_context_flags = {}
    for index, result in enumerate(primary):
        if index not in candidate_set:
            continue
        # An exact two-glyph 作战 is a suffix of 紧急作战, but its measured
        # ink span is normally much shorter.  The same 65px geometry guard is
        # used by the final unique-suffix recovery below; applying it before
        # scheduling avoids redundant ONNX fallback calls for ordinary nodes.
        wide_context_flags[index] = should_review_wide_context(
            result, evidence[index], lexicon)
    # The primary CTC result is already reliable for most labels.  Keep the
    # fallback confidence gate configurable so deployments can measure the
    # latency/accuracy trade-off on their own capture hardware.  The default
    # .65 is the fastest setting that retained every node in the current
    # development regression.  Margins, rejected output and suffix ambiguity
    # still independently schedule a review, so this does not turn a weak
    # lexical decision into an unconditional acceptance.
    try:
        fallback_confidence = float(os.environ.get("LCB_OCR_FALLBACK_CONFIDENCE", "0.65"))
    except ValueError:
        fallback_confidence = .80
    fallback_confidence = float(np.clip(fallback_confidence, .50, .95))
    # An exact, high-confidence dictionary hit is already a complete semantic
    # decision.  In particular, the CTC resolver reports a zero Top-2 margin
    # for some exact labels because no lexical runner-up exists; treating that
    # bookkeeping value as ambiguity used to send many dense-map cells through
    # two extra OCR views.  Keep fallback for weak/non-exact results and wide
    # context cases, while allowing the exact high-confidence path to remain a
    # single ONNX batch.  This changes scheduling only; it does not alter the
    # pixel evidence or acceptance rules.
    fallback_indices = [index for index, result in enumerate(primary)
                        if index in candidate_set and should_fallback_node(
                            result, fallback_confidence,
                            wide_context_flags.get(index, False))]
    skipped_by_icon = set()
    if icon_context is not None:
        try:
            from .node_icon_verifier import verify_nodes, can_skip_ocr_fallback
        except ImportError:
            from node_icon_verifier import verify_nodes, can_skip_ocr_fallback
        icon_started = time.perf_counter()
        probes = [{'id':item.get('id'), 'text':main['prediction'], 'confidence':main['confidence'],
                   'semantic':main,'textEvidence':evidence[index]}
                  for index,(item,main) in enumerate(zip(items,primary))]
        verify_nodes(image,probes,icon_context['centers'],icon_context['pitch'],'observe')
        icon_context['observations'] = {item['id']:item['iconEvidence'] for item in probes if item.get('iconEvidence')}
        for index in fallback_indices:
            observation = icon_context['observations'].get(items[index].get('id'),{})
            if can_skip_ocr_fallback(observation,primary[index]):
                skipped_by_icon.add(index)
        fallback_indices = [index for index in fallback_indices if index not in skipped_by_icon]
        icon_context['elapsedMs'] = (time.perf_counter()-icon_started)*1000
        icon_context['skippedFallbacks'] = len(skipped_by_icon)
    fallback = {}
    if fallback_indices:
        # Two complementary views are sent in the normal secondary batch. A
        # third, wider context view is prepared but decoded only when the
        # first two still disagree or are rejected. This keeps the common
        # path unchanged while giving clipped/faint labels one more chance.
        try:
            # Two views are the production default.  The optional third view
            # is useful for offline experiments, but the ablation on the full
            # development set showed no accuracy gain and added ~15--30 ms to
            # the tail, so it must be explicitly enabled.
            view_count = max(1, min(3, int(os.environ.get("LCB_OCR_FALLBACK_VIEWS", "2"))))
        except ValueError:
            view_count = 2

        def make_fallback_pair(index):
            # A third, stroke-enhanced view is useful only for labels where
            # the primary pass was rejected or nearly blank.  Keeping it out
            # of ordinary low-margin cases preserves the measured hot-path
            # latency while recovering thin/small Chinese glyphs.
            severe = (not primary[index].get("accepted") or
                      float(primary[index].get("confidence", 0.0)) < .55)
            if wide_context_flags.get(index, False):
                # Suffix ambiguity is resolved by the luminance-normalized
                # full band; avoid spending a second inference on the tight
                # crop, which tends to reproduce the same suffix.
                expanded = crop_region_expanded(image, items[index])
                pair = [wide_context_text_crop(expanded),
                        normalized_text_crop(source_crops[index])]
                if view_count >= 3 or severe:
                    pair.append(enhanced_text_crop(source_crops[index]))
            else:
                pair = [high_resolution_text_crop(source_crops[index]),
                        (hybrid_text_crop(source_crops[index])
                         if os.environ.get("LCB_OCR_FALLBACK_HYBRID", "0") == "1"
                         else normalized_text_crop(source_crops[index]))]
                if view_count >= 3 or severe:
                    # A slightly wider crop recovers a leading glyph that an
                    # aggressive Canny tight box can clip.  For a severe
                    # failure we instead use the stroke-enhanced crop; the
                    # wider context remains the optional third view when the
                    # operator explicitly requests LCB_OCR_FALLBACK_VIEWS=3.
                    pair.append(enhanced_text_crop(source_crops[index]) if severe else
                                 wide_context_text_crop(crop_region_expanded(
                                     image, items[index], left=8, right=8)))
            return pair
        fallback_pairs = preprocess_map(make_fallback_pair, fallback_indices)
        fallback_pair_by_index = dict(zip(fallback_indices, fallback_pairs))
        grouped = {}
        # Keep fallback batches at the primary 96px shape by default. Wider
        # crops preserve faint leading strokes; deployments may opt into a
        # 128px (or larger) fixed width with LCB_OCR_FALLBACK_WIDTH when
        # long labels or a different capture scale justify the cost.
        try:
            # Fallback crops are already localized text bands.  Padding them
            # to 128px forces the same CTC model to execute ~33% more columns
            # than the primary 96px batch, even when no additional glyph
            # context is present.  A full development-set A/B showed that
            # using the caller's fixed width (normally 96px) preserved all
            # node decisions while reducing fallback inference cost.  Keep a
            # wider width available through ``LCB_OCR_FALLBACK_WIDTH`` for
            # deployments whose captures contain unusually long labels.
            configured_fallback_width = int(os.environ.get("LCB_OCR_FALLBACK_WIDTH", str(max_width)))
        except ValueError:
            configured_fallback_width = max_width
        fallback_width = max(48, min(160, configured_fallback_width))
        # Decode every fallback view at the primary width by default.  A wider
        # canvas remains available for long/faint labels through the explicit
        # LCB_OCR_FALLBACK_WIDE_WIDTH override.  Keeping the default shape
        # equal to the hot-path batch avoids paying for unused CTC columns on
        # ordinary two-glyph labels.
        try:
            configured_fallback_wide_width = int(
                os.environ.get("LCB_OCR_FALLBACK_WIDE_WIDTH",
                               str(max_width)))
        except ValueError:
            configured_fallback_wide_width = max_width
        fallback_wide_width = max(fallback_width,
                                  min(160, configured_fallback_wide_width))

        def decode_view(view_indices, view_number):
            crops, owners = [], []
            for index in view_indices:
                pair = fallback_pair_by_index[index]
                crop = pair[view_number] if view_number < len(pair) else None
                if crop is not None and crop.size:
                    crops.append(crop)
                    owners.append(index)
            decode_width = fallback_width if view_number == 0 else fallback_wide_width
            decoded = recognize_crops_batch(crops, max_width=decode_width)
            values = {}
            for owner, (text, confidence) in zip(owners, decoded):
                values[owner] = resolve_node_text(text, confidence, lexicon)
            return values

        try:
            staged_fallback = bool(int(os.environ.get("LCB_OCR_STAGED_FALLBACK", "1")))
        except ValueError:
            staged_fallback = False
        # Two small ONNX calls have a disproportionate dispatch/shape setup
        # cost.  Unless a deployment explicitly disables it, decode both
        # fallback views in one batch.  The owner/index arrays retain the
        # exact same evidence, so this is a scheduling optimization rather
        # than a change to the recognition decision.  Staged mode remains
        # available for machines where avoiding the second view matters more
        # than one larger batch (LCB_OCR_FALLBACK_BATCH=0).
        try:
            # The staged two-pass path is the production default.  It avoids
            # decoding a second view for labels whose first fallback is
            # already decisive; set LCB_OCR_FALLBACK_BATCH=1 only for a
            # deployment-specific benchmark of one larger Session.run.
            batch_fallback = bool(int(os.environ.get("LCB_OCR_FALLBACK_BATCH", "0")))
        except ValueError:
            batch_fallback = True
        if batch_fallback:
            flat_crops, flat_owners, flat_views = [], [], []
            for pair_index, index in enumerate(fallback_indices):
                pair = fallback_pairs[pair_index]
                for view_number, crop in enumerate(pair):
                    if crop is not None and crop.size:
                        flat_crops.append(crop)
                        flat_owners.append(index)
                        flat_views.append(view_number)
            decoded = recognize_crops_batch(flat_crops, max_width=fallback_width)
            first_view, second_view, third_view = {}, {}, {}
            for owner, view_number, (text, confidence) in zip(flat_owners, flat_views, decoded):
                resolved = resolve_node_text(text, confidence, lexicon)
                if view_number == 0:
                    first_view[owner] = resolved
                elif view_number == 1:
                    second_view[owner] = resolved
                else:
                    third_view[owner] = resolved
            # Keep the staged switch's semantics for fusion: when it is on,
            # a second view is ignored for labels whose first view is already
            # strong. It was still decoded in the shared batch to avoid a
            # second Session.run call; the decision and accuracy are stable.
            for owner, resolved in first_view.items():
                grouped.setdefault(owner, []).append(resolved)
            for owner, resolved in second_view.items():
                if (not staged_fallback or
                        not first_view.get(owner, {}).get("accepted") or
                        first_view[owner].get("prediction") == "空节点" or
                        first_view[owner].get("margin", 0.0) < .10 or
                        (first_view[owner].get("prediction") != primary[owner].get("prediction") and
                         first_view[owner].get("margin", 0.0) < .18)):
                    grouped.setdefault(owner, []).append(resolved)
            for owner, resolved in third_view.items():
                first = first_view.get(owner, {})
                second = second_view.get(owner, {})
                unresolved = (not first.get("accepted") or not second.get("accepted") or
                              first.get("prediction") == "空节点" or
                              second.get("prediction") == "空节点" or
                              first.get("prediction") != second.get("prediction"))
                if not staged_fallback or unresolved:
                    grouped.setdefault(owner, []).append(resolved)
        else:
            first_view = decode_view(fallback_indices, 0)
            for owner, resolved in first_view.items():
                grouped.setdefault(owner, []).append(resolved)
            if staged_fallback:
                second_indices = [index for index in fallback_indices
                                  if len(fallback_pair_by_index[index]) > 1 and
                                  (not first_view.get(index, {}).get("accepted") or
                                   first_view[index].get("prediction") == "空节点" or
                                   first_view[index].get("margin", 0.0) < .10 or
                                   (first_view[index].get("prediction") != primary[index].get("prediction") and
                                    first_view[index].get("margin", 0.0) < .18))]
            else:
                second_indices = [index for index in fallback_indices
                                  if len(fallback_pair_by_index[index]) > 1]
            second_view = decode_view(second_indices, 1) if second_indices else {}
            for owner, resolved in second_view.items():
                grouped.setdefault(owner, []).append(resolved)
            # The wider third view is an ambiguity-only guard. In particular,
            # it is useful when both tight views see punctuation/partial text
            # but the label itself is still present in the fixed band.
            third_indices = [index for index in second_indices
                             if len(fallback_pair_by_index[index]) > 2 and
                             (not first_view.get(index, {}).get("accepted") or
                              not second_view.get(index, {}).get("accepted") or
                              first_view.get(index, {}).get("prediction") == "空节点" or
                              second_view.get(index, {}).get("prediction") == "空节点" or
                              first_view.get(index, {}).get("prediction") != second_view.get(index, {}).get("prediction"))]
            third_view = decode_view(third_indices, 2) if third_indices else {}
            for owner, resolved in third_view.items():
                grouped.setdefault(owner, []).append(resolved)
        for index, candidates in grouped.items():
            accepted = [item for item in candidates if item["accepted"] and item["prediction"] != "空节点"]
            if accepted:
                # Agreement across the two views wins. Otherwise retain the
                # best lexical candidate and let the conflict logic below
                # reject a weak disagreement instead of forcing Top-1.
                by_prediction = {}
                for item in accepted:
                    by_prediction.setdefault(item["prediction"], []).append(item)
                # If one OCR view returns only a suffix (作战) and another
                # recovers a longer dictionary label (紧急作战), prefer the
                # longer exact lexical match.  This fixes a systematic crop
                # disagreement without guessing from sample identity.
                suffix_candidates = []
                for short in accepted:
                    for long in accepted:
                        if (short is long or not short.get("exact") or not long.get("exact")
                                or len(str(long["prediction"])) <= len(str(short["prediction"]))
                                or not str(long["prediction"]).endswith(str(short["prediction"]))):
                            continue
                        if float(long.get("confidence", 0.0)) + .12 >= float(short.get("confidence", 0.0)):
                            suffix_candidates.append(long)
                if suffix_candidates:
                    fallback[index] = max(suffix_candidates,
                                          key=lambda item: (len(str(item["prediction"])), item["confidence"], item["margin"]))
                else:
                    consensus = max(by_prediction.values(), key=lambda values: (len(values), max(v["confidence"] for v in values)))
                    fallback[index] = max(consensus, key=lambda item: (len(consensus) > 1, item["exact"], item["similarity"], item["margin"], item["confidence"]))
            else:
                fallback[index] = max(candidates, key=lambda item: (item["similarity"], item["confidence"]), default=None)
    results = []
    for index, (item, main) in enumerate(zip(items, primary)):
        alternate = fallback.get(index)
        selected = main
        decision = "primary" if evidence[index]["hasText"] else "pixel-empty-prefilter"
        if alternate and alternate["accepted"] and alternate["prediction"] != "空节点":
            # Exact lexical agreement wins over a weak primary result.  For
            # two accepted but different labels, require a materially better
            # lexical margin; otherwise retain an explicit ambiguity rather
            # than silently guessing between similar node names.
            primary_quality = (main["exact"], main["similarity"], main["margin"])
            alternate_quality = (alternate["exact"], alternate["similarity"], alternate["margin"])
            stronger = (alternate["exact"] and not main["exact"]) or (
                alternate["prediction"] == main["prediction"] and
                (alternate["similarity"] > main["similarity"] + .04 or
                 alternate["margin"] > main["margin"] + .04))
            if stronger or not main["accepted"]:
                selected, decision = alternate, "fallback-exact" if alternate["exact"] else "fallback-lexicon"
            elif alternate["prediction"] != main["prediction"] and alternate["margin"] < .12:
                selected = {**main, "prediction": "未知节点", "accepted": False,
                            "margin": min(main["margin"], alternate["margin"]),
                            "runnerUp": alternate["prediction"]}
                decision = "conflicting-ambiguous"
        elif alternate:
            main_has_cjk = bool(re.search(r"[\u3400-\u9fff]", str(main.get("raw", ""))))
            fallback_has_cjk = bool(re.search(r"[\u3400-\u9fff]", str(alternate.get("raw", ""))))
            if not main_has_cjk and not fallback_has_cjk:
                selected = {**main, "prediction": "空节点", "nearest": "空节点",
                            "accepted": True, "similarity": 1.0, "margin": 1.0}
                decision = "non-cjk-consensus-empty"
            elif alternate["prediction"] != "空节点" and alternate["similarity"] > main["similarity"]:
                selected, decision = alternate, "fallback-ambiguous"
        # OCR sometimes sees only the high-contrast suffix although Canny
        # clearly observes a much wider label.  Use that measured glyph span
        # only when the runtime lexicon has exactly one longer label ending in
        # the accepted text. This is a font/layout prior, not a sample lookup,
        # and leaves ordinary two-glyph 作战 labels unchanged.
        prediction = str(selected.get("prediction", ""))
        longer_suffixes = [str(label) for label in lexicon
                           if len(str(label)) >= len(prediction) + 2 and
                           prediction and str(label).endswith(prediction)]
        if (os.environ.get('LCB_OCR_WIDTH_SUFFIX_GUESS', '0') == '1' and
                selected.get("accepted") and prediction == "作战" and
                evidence[index].get("horizontalSpan", 0) >= 65 and
                len(longer_suffixes) == 1):
            selected = {**selected, "prediction": longer_suffixes[0],
                        "nearest": longer_suffixes[0], "accepted": True,
                        "runnerUp": prediction, "exact": False}
            decision = "wide-span-unique-suffix"
        results.append({"id": item.get("id", ""), "text": selected["prediction"],
                        "rawText": selected["raw"], "confidence": selected["confidence"],
                        "roi": item.get("roi") or {}, "boxes": [],
                        "detected": selected["prediction"] not in {"空节点", "未知节点"},
                        "method": "paddle-ctc-node-cascade", "semantic": selected,
                        "decision": decision,
                        "iconSkippedFallback": index in skipped_by_icon,
                        "textEvidence": evidence[index],
                        "sourceTextBounds": source_bounds[index],
                        "primaryCoordinateSpace": "source" if index in original_primary else "frame",
                        "primary": primary[index], "fallback": alternate})
    return results, len(fallback_indices), len(items) - len(candidate_indices), (time.perf_counter() - started) * 1000


def recognize_digit_items_batch(image, items, max_width=96):
    """Run all AP enhancement variants in one recognition batch."""
    flat, ownership = [], []
    classical = {index: [] for index in range(len(items))}
    for item_index, item in enumerate(items):
        crop = crop_region(image, item)
        for variant_index, variant in enumerate(digit_variants(crop)):
            value, confidence, raw = recognize_classical_digit(variant)
            if value:
                classical[item_index].append({"text": value, "rawText": value,
                                              "confidence": confidence, "variant": variant_index,
                                              "method": "classical-shape", "raw": raw})
            flat.append(variant)
            ownership.append((item_index, variant_index))
    outputs = REC_SESSION.run(None, {REC_INPUT: preprocess_rec_batch(flat, max_width)})[0] if flat else []
    decoded = {index: list(values) for index, values in classical.items()}
    for output, (item_index, variant_index) in zip(outputs, ownership):
        text, confidence = decode_digit_output(output)
        decoded[item_index].append({"text": text, "rawText": text, "confidence": confidence,
                                    "variant": variant_index, "method": "paddle-ctc-batch"})
    results = []
    for index, item in enumerate(items):
        candidates = [entry for entry in decoded[index] if len(entry["text"]) in (1, 2)]
        chosen = max(candidates or decoded[index],
                     key=lambda entry: (entry["confidence"], len(entry["text"]) > 0),
                     default={"text": "", "rawText": "", "confidence": 0.0})
        results.append({"id": item.get("id", ""), "text": chosen.get("text", ""),
                        "rawText": chosen.get("rawText", ""),
                        "confidence": float(chosen.get("confidence", 0.0)),
                        "roi": item.get("roi") or {}, "boxes": [], "detected": False,
                        "variant": chosen.get("variant"), "method": chosen.get("method"),
                        "candidates": decoded[index]})
    return results


def recognize_difficulty_badge(image):
    """Read the N-level numeral from the lower-left badge of a normalized frame.

    The badge has no useful text box for the DB detector.  Segment its compact
    low-saturation bright glyphs, decode all components in one existing MAA
    recognition batch, then join horizontally aligned one/two-digit groups.
    """
    if image is None or image.size == 0 or REC_SESSION is None:
        return {'status': 'unknown', 'value': None, 'confidence': 0., 'candidates': []}
    height, width = image.shape[:2]
    y0, x1 = round(height*.72), round(width*.11)
    roi = image[y0:height, 0:x1]
    if roi.size == 0:
        return {'status': 'unknown', 'value': None, 'confidence': 0., 'candidates': []}
    gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
    saturation = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)[:, :, 1]
    components = []
    for view, threshold in enumerate((120, 145, 170)):
        mask = ((gray > threshold) & (saturation < 120)).astype(np.uint8)
        _, _, stats, _ = cv2.connectedComponentsWithStats(mask, 8)
        for x, y, w, h, area in stats[1:]:
            # Thin badge borders can be decoded as digit 1.  Requiring a
            # plausible glyph aspect ratio removes them without sample lookup.
            if (2 <= w <= 15 and 7 <= h <= 21 and w/max(h, 1) >= .22
                    and area >= 10 and y >= 8):
                component = (int(x), int(y), int(w), int(h), int(area))
                crop = roi[max(0, y-3):min(roi.shape[0], y+h+3),
                           max(0, x-3):min(roi.shape[1], x+w+3)]
                components.append((view, component, crop))
    crops = [crop for _, _, crop in components]
    outputs = REC_SESSION.run(None, {REC_INPUT: preprocess_rec_batch(crops, 48)})[0] if crops else []
    decoded = [(decode_digit_output(output), view, box) for output, (view, box, _) in zip(outputs, components)]
    by_view = {}
    for value, view, box in decoded:
        by_view.setdefault(view, []).append((box, value))
    candidates = []
    for view, items in by_view.items():
        items.sort(key=lambda item: item[0][0])
        for index, (first, first_value) in enumerate(items):
            groups = [((first, first_value),)]
            for second, second_value in items[index+1:index+4]:
                gap = second[0]-(first[0]+first[2])
                first_y, second_y = first[1]+first[3]/2, second[1]+second[3]/2
                if (-1 <= gap <= 9 and abs(first_y-second_y) <= max(3, .28*max(first[3], second[3]))
                        and .55 <= first[3]/max(second[3], 1) <= 1.8):
                    groups.append(((first, first_value), (second, second_value)))
            for group in groups:
                values = [entry[1] for entry in group]
                if not all(text and confidence >= .72 for text, confidence in values):
                    continue
                text = ''.join(value[0] for value in values)
                numeric = int(text)
                if not 0 <= numeric <= 99:
                    continue
                bottom = max(entry[0][1]+entry[0][3] for entry in group)
                confidence = min(value[1] for value in values)
                score = bottom+(25 if len(group) == 2 else 0)+confidence*5-view*.2
                candidates.append({'value': numeric, 'text': text, 'confidence': float(confidence),
                                   'score': float(score), 'view': view,
                                   'boxes': [[entry[0][0], entry[0][1]+y0, entry[0][2], entry[0][3]]
                                             for entry in group]})
    candidates.sort(key=lambda item: item['score'], reverse=True)
    if not candidates:
        return {'status': 'unknown', 'value': None, 'confidence': 0., 'candidates': []}
    best = candidates[0]
    # Require either a two-digit reading or agreement across two threshold
    # views.  This keeps stray single HUD glyphs from fixing the domain radius.
    support = sum(item['value'] == best['value'] for item in candidates)
    confirmed = len(best['text']) == 2 or support >= 2
    return {'status': 'confirmed' if confirmed else 'ambiguous', 'value': best['value'] if confirmed else None,
            'confidence': round(best['confidence'], 4), 'support': support,
            'roi': [0, y0, x1, height-y0], 'candidates': candidates[:5],
            'algorithm': 'badge bright-component + MAA digit-constrained CTC'}


def build_player_grid_candidates(construction):
    """Create marker candidates for the visually selected construction.

    Player evidence is deliberately derived only after the construction
    scorer has selected a grid.  This keeps marker artwork out of node
    semantics and avoids scanning every floor layout on each frame.
    """
    if not construction:
        return []
    seed = construction.get('gridSeed') or CONSTRUCTION_SEEDS.get(
        f"{construction.get('rows')}x{construction.get('columns')}")
    if not seed:
        return []
    ox, oy, sx, sy = seed
    candidates = []
    for node in construction.get("nodes", []):
        cx = round(ox + (int(node["column"]) - 1) * sx)
        cy = round(oy + (int(node["row"]) - 1) * sy)
        candidates.append({"id": node["id"], "roi": {
            "x": cx - 58, "y": cy - 70, "width": 116, "height": 140}})
    return candidates


def scan_player_from_frame(gray, construction, templates, map_region=None,
                           threshold=.48, global_fallback=False):
    """Run the shared OpenCV player fast path on an already decoded frame."""
    if not templates or not construction:
        return None
    try:
        try:
            from . import opencv_orb_matcher as matcher
        except ImportError:
            import opencv_orb_matcher as matcher
        candidates = build_player_grid_candidates(construction)
        if not candidates:
            return None
        # The focus ring is the location-specific artwork: unlike the small
        # opaque current-marker sprite it is painted around the active node
        # and therefore does not produce bright false positives on unrelated
        # cells.  Keep current_marker as a compatibility fallback only when
        # the focus asset is unavailable.
        # The complete focus sheet contains the location-specific ring and
        # node silhouette.  Cursor-tip is only the small ``YOU ARE HERE``
        # label; using it as the primary template correlates with unrelated
        # bright text and was the source of systematic false grid cells on
        # dense maps.  Keep cursor-tip as a fallback for captures where the
        # focus sheet is unavailable.
        focus_templates = [item for item in templates
                           if item.get("assetKey") in {"playerFocus", "playerCurrentMarker"}]
        if not focus_templates:
            focus_templates = [item for item in templates
                               if item.get("assetKey") == "playerCursorTip"]
        marker_templates = [item for item in templates
                            if item.get("assetKey") == "playerCurrentMarker"]
        templates = focus_templates or marker_templates or list(templates[:1])
        if global_fallback and isinstance(map_region, dict) and all(
                key in map_region for key in ("x", "y", "width", "height")):
            candidates.append({"id": "player-map-region", "roi": map_region})
        prepared = matcher.prepare_templates(templates, 600)
        matches = matcher.scan_player_candidates(
            gray, candidates, prepared, float(threshold))
        return {"matches": matches, "algorithm": "shared-player-fixed-grid-template",
                "confirmedCandidates": matches[0].get("confirmedCandidates", 0)
                if matches else 0}
    except Exception as error:
        return {"matches": [], "algorithm": "shared-player-fixed-grid-template",
                "reason": str(error)}


def detect_realtopia_core(image, results, centers=None, pitch=101.):
    """Detect the red crossed emergency node used as 实托邦's core marker."""
    if image is None or not results:
        return None
    hsv = cv2.cvtColor(image, cv2.COLOR_BGR2HSV)
    candidates = []
    for item in results:
        text = str(item.get("text") or item.get("semantic", {}).get("prediction") or "")
        if "紧急作战" not in text:
            continue
        roi = item.get("roi") or {}
        try:
            cx = int(round(float(roi.get("x", 0)) + float(roi.get("width", 0)) * .5))
            cy = int(round(float(roi.get("y", 0)) - 31))
        except (TypeError, ValueError):
            continue
        if centers and item.get('id') in centers:
            cx, cy = map(int, centers[item['id']])
        radius = max(15, round(42*pitch/101.))
        x0, x1 = max(0, cx - radius), min(hsv.shape[1], cx + radius)
        y0, y1 = max(0, cy - radius), min(hsv.shape[0], cy + radius)
        patch = hsv[y0:y1, x0:x1]
        if patch.size == 0:
            continue
        red = (((patch[:, :, 0] <= 12) | (patch[:, :, 0] >= 170)) &
               (patch[:, :, 1] >= 80) & (patch[:, :, 2] >= 70))
        yy, xx = np.ogrid[:patch.shape[0], :patch.shape[1]]
        dist = np.sqrt((xx - (cx - x0)) ** 2 + (yy - (cy - y0)) ** 2)
        ring = (dist >= radius*18/42) & (dist <= radius)
        red_score = float(np.mean(red[ring])) if np.any(ring) else 0.0
        gray_patch = cv2.cvtColor(patch, cv2.COLOR_HSV2BGR)
        edge = cv2.Canny(cv2.cvtColor(gray_patch, cv2.COLOR_BGR2GRAY), 40, 120)
        edge_score = float(np.mean(edge[ring] > 0)) if np.any(ring) else 0.0
        bright = (patch[:, :, 1] < 70) & (patch[:, :, 2] > 170)
        bright_score = float(np.mean(bright[ring])) if np.any(ring) else 0.0
        # Ordinary emergency artwork is red but compact.  The crossed core
        # effect adds a much denser bright/edge halo, so combine all three
        # channels instead of thresholding redness alone.
        score = .25 * red_score + .55 * edge_score + .20 * bright_score
        candidates.append((score, item))
    if not candidates:
        return None
    score, item = max(candidates, key=lambda pair: pair[0])
    if score < .125:
        return None
    return {"type": "realtopia-core", "name": "实托邦核心", "nodeId": item.get("id"),
            "score": round(score, 4), "confidence": round(min(.99, .55 + score * 3.0), 4),
            "evidence": "紧急作战节点周围红色删除符号/交叉特效像素"}


def registered_construction(construction, ranking):
    if not construction or not ranking:
        return construction
    candidate = next((c for c in ranking.get('candidates', []) if c['id'] == construction['id']), {})
    return {**construction, **{k: candidate[k] for k in ('gridSeed', 'mapRoi') if k in candidate}}


def clip_node_regions(regions, shape):
    """Keep reported ROI origins identical to the actual image slice."""
    clipped = []
    for item in regions:
        if not item.get('nodeSemantic') or not item.get('roi'):
            clipped.append(item)
            continue
        roi = item['roi']
        x, y, w, h = (int(round(roi[k])) for k in ('x', 'y', 'width', 'height'))
        x0, y0 = max(0, min(shape[1], x)), max(0, min(shape[0], y))
        x1, y1 = max(x0, min(shape[1], x+w)), max(y0, min(shape[0], y+h))
        clipped.append({**item, 'roi': {'x': x0, 'y': y0, 'width': x1-x0, 'height': y1-y0}})
    return clipped


def map_presence_evidence(construction_ranking, results):
    """Require independent map evidence before a live frame is publishable.

    Construction topology deliberately has high recall and can rank arbitrary
    scenes. It therefore must be corroborated by node OCR, a floor title, or
    the map action-point field. This result is advisory for still images and a
    hard publication gate for monitored video.
    """
    candidates = (construction_ranking or {}).get('candidates', [])
    candidate = candidates[0] if candidates else {}
    nodes = [item for item in results
             if item and str(item.get('id', '')).startswith('node:')]
    ignored = {'', '空节点', '林间空地', '未知节点'}
    meaningful = [item for item in nodes if str(item.get('text', '')) not in ignored]
    confident = [item for item in meaningful if float(item.get('confidence', 0) or 0) >= .45]
    action = next((item for item in results if item and item.get('id') == 'actionPoints'), None)
    action_text = str((action or {}).get('text', '')).strip()
    floor = (construction_ranking or {}).get('floorEvidence') or {}
    score = float(candidate.get('score', 0) or 0)
    # Five independent fixed-grid labels are a conservative live-scene gate.
    # Floor/AP alone are easy to hallucinate on menus and battle HUDs; they
    # remain useful diagnostics but may not publish a map without node proof.
    corroborated = len(confident) >= 5
    return {'accepted': bool(score >= .48 and corroborated),
            'constructionScore': round(score, 4),
            'constructionId': candidate.get('id'),
            'floorConfirmed': floor.get('status') == 'confirmed',
            'actionPointsDetected': action_text.isdigit(),
            'meaningfulNodeCount': len(meaningful),
            'confidentNodeCount': len(confident),
            'reason': ('corroborated-map' if score >= .48 and corroborated
                       else 'construction-not-corroborated')}


def process(request):
    started = time.perf_counter()
    # Padding must not cross a decoder size threshold and silently halve the
    # game pixels. Normalize original captures only after lossless decoding.
    image, decoded_frame_hit = decode_request_frame(request)
    original_image = image
    source_is_low_resolution = image.shape[1] < 1000 or image.shape[0] < 600
    timings = {"decodeMs": round((time.perf_counter() - started) * 1000, 2)}
    timings["decodedFrameCacheHit"] = bool(decoded_frame_hit)
    phase_started = time.perf_counter()
    normalized_title_bar = 0
    frame_transform = None
    if request.get("normalizeFrame"):
        if os.environ.get('LCB_FRAME_MODE', 'content') != 'legacy':
            try:
                from .frame_geometry import normalize_capture
            except ImportError:
                from frame_geometry import normalize_capture
            image, frame_transform = normalize_capture(image)
            normalized_title_bar = frame_transform['titleBarPixels']
        else:
            image, normalized_title_bar = normalize_input_frame(image)
    timings["normalizeMs"] = round((time.perf_counter() - phase_started) * 1000, 2)
    cache_key = str(request.get("staticCacheKey", ""))[:120]
    if request.get("fastFrameProbe"):
        # Gate-only calls do not need ONNX. If the last real inference has
        # gone idle, tear down its sessions before serving more live probes.
        release_idle_model_sessions()
        probe = fast_frame_probe(image, cache_key)
        # Stable/non-map frames are the common monitoring case. Do not retain
        # their multi-megabyte decoded ndarray; cache it only when the renderer
        # will immediately submit the same frame for complete OCR.
        if probe.get("shouldRecognize"):
            retain_decoded_probe_frame(request.get("frameCacheKey", ""), image)
        return {"requestId": request.get("requestId"), **probe,
                "pipelineVersion": PIPELINE_VERSION,
                "timings": {**timings, "probeMs": probe["elapsedMs"],
                            "totalMs": round((time.perf_counter() - started) * 1000, 2)}}
    use_static_cache = bool(request.get("reuseStaticRecognition") and cache_key)
    cache_entry = STATIC_RECOGNITION_CACHE.get(cache_key) if use_static_cache else None
    cached_construction = None
    current_signature = None
    cache_hit = False
    construction_cache_hit = False
    changed_node_ids = []
    changed_player_ids = []
    player_cache_hit = False
    dynamic_cache_hit = False
    cache_differences = None
    frame_change_class = "initial"
    major_scene_change = False
    major_scene_confirmed = False
    pending_major_signature = None
    if cache_entry and cache_entry.get("autoConstructionId"):
        phase_started = time.perf_counter()
        cached_construction = next((item for item in request.get("constructionCatalog", [])
                                    if item.get("id") == cache_entry["autoConstructionId"]), None)
        cached_construction = registered_construction(cached_construction, cache_entry.get('constructionRanking'))
        current_signature = static_frame_signature(image, cached_construction)
        cache_analysis = static_frame_analysis(cache_entry["signature"], current_signature)
        cache_differences = cache_analysis["differences"]
        frame_change_class = cache_analysis.get("changeClass", "local")
        major_scene_change = bool(cache_analysis.get("majorSceneChange", False))
        if major_scene_change:
            pending_major_signature = cache_entry.get("pendingMajorSignature")
            if pending_major_signature is not None:
                settled = static_frame_analysis(pending_major_signature, current_signature)
                # The new scene may contain local animation. It is accepted as
                # settled as long as it is not another map-sized jump.
                major_scene_confirmed = not settled.get("majorSceneChange", False)
        changed_node_ids = cache_analysis["changedNodeIds"]
        changed_player_ids = cache_analysis.get("changedPlayerIds", [])
        construction_cache_hit = cache_analysis["sceneStable"]
        cache_hit = construction_cache_hit and cache_analysis["textStable"]
        if cache_entry.get("hits", 0) >= max(1, min(300, int(request.get("staticCacheMaxHits", STATIC_CACHE_MAX_HITS)))):
            cache_hit = False
            construction_cache_hit = False
            changed_node_ids = []
            changed_player_ids = []
        timings["staticSignatureMs"] = round((time.perf_counter() - phase_started) * 1000, 2)
    else:
        timings["staticSignatureMs"] = 0.0
    supplied_construction_ranking = request.get("constructionRankingHint")
    if supplied_construction_ranking:
        construction_ranking = copy.deepcopy(supplied_construction_ranking)
        supplied_id = ((construction_ranking.get("candidates") or [{}])[0].get("id"))
        if cache_entry and supplied_id != cache_entry.get("autoConstructionId"):
            # A downstream pipeline stage may receive a newer construction
            # while its local semantic cache still describes the old map.
            # Never reuse node/player observations across that boundary.
            cache_hit = False
            construction_cache_hit = False
            changed_node_ids = []
            changed_player_ids = []
        timings["constructionHintMs"] = 0.0
    else:
        construction_ranking = (copy.deepcopy(cache_entry["constructionRanking"])
                                if construction_cache_hit else None)
    if (not supplied_construction_ranking and not construction_cache_hit
            and request.get("recognizeConstruction") and request.get("constructionCatalog")):
        phase_started = time.perf_counter()
        floor_mode = request.get('floorTitleMode',os.environ.get('LCB_FLOOR_TITLE','on'))
        if floor_mode not in {'on','off','observe'}:
            raise ValueError('floorTitleMode must be on, off or observe')
        floor_evidence = None
        if floor_mode != 'off':
            try:
                from .floor_title_recognizer import recognize_floor_title, fuse_floor_evidence
            except ImportError:
                from floor_title_recognizer import recognize_floor_title, fuse_floor_evidence
            floor_started = time.perf_counter()
            floor_evidence = recognize_floor_title(image,recognize_crops_batch,tight_text_crop,
                (frame_transform or {}).get('contentRoi'))
            timings['floorTitleMs'] = round((time.perf_counter()-floor_started)*1000,2)
        construction_ranking = rank_constructions(image, request["constructionCatalog"],
            limit=len(request['constructionCatalog']) if floor_mode=='on' else 3,
            floor_hint=(floor_evidence['floor'] if floor_mode=='on' and floor_evidence.get('status')=='confirmed' else None))
        if floor_mode=='on':
            construction_ranking = fuse_floor_evidence(construction_ranking,floor_evidence)
        elif floor_evidence is not None:
            construction_ranking['floorEvidence'] = floor_evidence
            construction_ranking['floorApplied'] = False
        timings["constructionMs"] = round((time.perf_counter() - phase_started) * 1000, 2)
        timings['constructionMs'] = round(timings['constructionMs']-timings.get('floorTitleMs',0),2)
    elif not supplied_construction_ranking:
        timings["constructionMs"] = float(construction_ranking.get("elapsedMs", 0.0)) if construction_ranking else 0.0
    else:
        timings["constructionMs"] = 0.0
    regions = list(request.get("regions", []))[:180]
    auto_construction_id = None
    node_centers = {}
    node_pitch = 101.
    if request.get("autoNodeSemantics") and construction_ranking and construction_ranking["candidates"]:
        auto_construction_id = construction_ranking["candidates"][0]["id"]
        construction = next((item for item in request["constructionCatalog"]
                             if item.get("id") == auto_construction_id), None)
        seed = (construction_ranking['candidates'][0].get('gridSeed') or CONSTRUCTION_SEEDS.get(
            f"{construction['rows']}x{construction['columns']}")) if construction else None
        if construction and seed:
            ox, oy, sx, sy = seed
            node_pitch = min(sx, sy)
            for node in sorted(construction["nodes"],
                               key=lambda item: (item["row"], item["column"])):
                cx = round(ox + (node["column"] - 1) * sx)
                cy = round(oy + (node["row"] - 1) * sy)
                # Keep the public evaluator/renderer node contract stable.
                # Catalog ids include the floor prefix (for example
                # ``f2-r1-c1``), while fixed-grid observations use ``r1c1``.
                # Emitting the latter here allows the OCR result to be joined
                # to the corresponding geometric node without consulting any
                # sample metadata.
                node_key = f"r{int(node['row'])}c{int(node['column'])}"
                if not (0 <= cx < image.shape[1] and 0 <= cy < image.shape[0]):
                    continue
                node_centers[f'node:{node_key}'] = (cx, cy)
                scale = float(np.clip(min(sx, sy)/101., .7, 1.8))
                regions.append({"id": f"node:{node_key}", "nodeSemantic": True,
                                "roi": {"x": round(cx - 46*scale), "y": round(cy + 15*scale),
                                        "width": round(92*scale), "height": round(36*scale)}})
        regions = regions[:180]
    node_regions = {}
    if request.get('diagnosticNodeBoxes', False):
        try:
            from .node_region_evidence import detect_node_regions
        except ImportError:
            from node_region_evidence import detect_node_regions
        node_regions = detect_node_regions(image, node_centers, node_pitch)
    regions = clip_node_regions(regions, image.shape)
    # The player marker is a separate evidence channel.  When requested, run
    # it here after construction selection so decoding, normalization and grid
    # coordinates are shared with OCR.  The renderer can then skip its second
    # OpenCV sidecar request for the same pixels.
    player_scan = None
    player_scan_elapsed = 0.0
    if request.get("autoPlayerGrid") and request.get("playerTemplates") and auto_construction_id:
        construction = next((item for item in request.get("constructionCatalog", [])
                             if item.get("id") == auto_construction_id), None)
        construction = registered_construction(construction, construction_ranking)
        # A static map cache may safely reuse the player result only when all
        # fixed-grid marker candidate crops are unchanged.  This is separate
        # from the text/map cache because a marker move can be visually small.
        cached_player = (cache_entry.get("playerScan") if cache_entry else None)
        player_cache_hit = bool(construction_cache_hit and cached_player
                                and not changed_player_ids
                                and cache_entry.get("signature", {}).get("playerNodes"))
        if player_cache_hit:
            player_scan = copy.deepcopy(cached_player)
            player_scan.pop("elapsedMs", None)
            player_scan["cached"] = True
        else:
            player_started = time.perf_counter()
            player_scan = scan_player_from_frame(
                cv2.cvtColor(image, cv2.COLOR_BGR2GRAY), construction,
                request.get("playerTemplates", []), request.get("playerRegion"),
                float(request.get("playerThreshold", .48)))
            player_scan_elapsed = (time.perf_counter() - player_started) * 1000
    timings["playerMs"] = round(player_scan_elapsed, 2)
    try:
        from .node_icon_verifier import resolve_mode, verify_nodes
    except ImportError:
        from node_icon_verifier import resolve_mode, verify_nodes
    requested_icon_mode = request.get('nodeIconMode',os.environ.get('LCB_NODE_ICONS','auto'))
    icon_mode, source_pitch = resolve_mode(
        requested_icon_mode,node_pitch,frame_transform,
        request.get('nodeIconSourceScale',1.))
    icon_schedule = request.get('nodeIconSchedule',os.environ.get('LCB_ICON_SCHEDULE','primary'))
    if icon_schedule not in {'post','primary'}:
        raise ValueError('nodeIconSchedule must be post or primary')
    icon_context = ({'centers':node_centers,'pitch':node_pitch,'observations':{}}
                    if icon_mode == 'fuse' and icon_schedule == 'primary' else None)
    results = [None] * len(regions)
    semantic_indices = [index for index, item in enumerate(regions)
                        if item.get("nodeSemantic") and not item.get("digitOnly")]
    digit_indices = [index for index, item in enumerate(regions) if item.get("digitOnly")]
    direct_indices = [index for index, item in enumerate(regions)
                      if item.get("batchDirect") and not item.get("digitOnly")
                      and index not in semantic_indices]
    batch_elapsed = 0.0
    fallback_count = 0
    prefiltered_count = 0
    node_decision_counts = {}
    lexicon = [str(value) for value in request.get("nodeLexicon", []) if str(value).strip()]
    if construction_cache_hit:
        cached_nodes = cache_entry.get("nodeResults", {})
        for index in semantic_indices:
            node_id = regions[index].get("id")
            result = cached_nodes.get(node_id) if node_id not in changed_node_ids else None
            if result is not None:
                results[index] = copy.deepcopy(result)
        semantic_indices = [index for index in semantic_indices if results[index] is None]
        # The map can be safely reused while AP is independently re-read on a
        # visible counter change. The small threshold intentionally favours a
        # refresh over a stale counter when HUD animation adds uncertainty.
        if cache_differences and cache_differences.get("action", 1.0) <= .006:
            cached_regions = cache_entry.get("dynamicResults", {})
            for index in digit_indices:
                result = cached_regions.get(regions[index].get("id"))
                if result is not None:
                    results[index] = copy.deepcopy(result)
            digit_indices = [index for index in digit_indices if results[index] is None]
            dynamic_cache_hit = not digit_indices
    if semantic_indices and lexicon:
        batch_started = time.perf_counter()
        semantic_items = [regions[index] for index in semantic_indices]
        decoded, fallback_count, prefiltered_count, semantic_elapsed = recognize_node_semantics_batch(
            image, semantic_items,
            max(48, min(320, int(request.get("batchMaxWidth", 96)))), lexicon,
            low_resolution=source_is_low_resolution and os.environ.get('LCB_OCR_LOWRES_ENHANCE', '0') == '1',
            original_image=original_image, frame_transform=frame_transform,
            source_mode=request.get('sourceNodeOcr', os.environ.get('LCB_SOURCE_OCR', 'off')),
            icon_context=icon_context)
        for index, result in zip(semantic_indices, decoded):
            results[index] = result
        batch_elapsed += semantic_elapsed
        for result in decoded:
            decision = str(result.get("decision", "unknown"))
            node_decision_counts[decision] = node_decision_counts.get(decision, 0) + 1
    timings["nodeOcrMs"] = round(batch_elapsed-(icon_context or {}).get('elapsedMs',0), 2)
    # A node ROI that passed the cheap text-existence gate but was classified
    # as having no text is still a meaningful semantic observation: it is an
    # empty map cell.  Do not send these fixed-grid node items to the generic
    # DB detector below.  The generic detector can return unrelated HUD text
    # or leave the cell unset, which made the first (single-request) blind
    # path disagree with the explicit diagnostic pass.  Keep the same schema
    # as OCR results so the JavaScript layer can map it to 林间空地.
    for index, item in enumerate(regions):
        if results[index] is not None or not item.get("nodeSemantic"):
            continue
        results[index] = {"id": item.get("id", ""), "text": "空节点",
                          "rawText": "", "confidence": 1.0,
                          "roi": item.get("roi") or {}, "boxes": [],
                          "detected": False, "variant": None,
                          "method": "fixed-grid-empty-prefilter",
                          "semantic": {"raw": "", "prediction": "空节点",
                                       "nearest": "空节点", "similarity": 1.0,
                                       "margin": 1.0, "confidence": 1.0,
                                       "accepted": True, "runnerUp": None,
                                       "exact": False},
                          "decision": "pixel-empty-prefilter",
                          # No semantic batch was run for this item (for
                          # example when the caller omitted a lexicon), so
                          # there is deliberately no evidence object to
                          # attach.  Keep the schema nullable rather than
                          # referencing the batch-local ``evidence`` name.
                          "textEvidence": None,
                          "primary": None, "fallback": None}
    if direct_indices:
        batch_started = time.perf_counter()
        direct_items = [regions[index] for index in direct_indices]
        decoded = recognize_direct_batch(image, direct_items,
                                         max(48, min(320, int(request.get("batchMaxWidth", 96)))))
        for index, result in zip(direct_indices, decoded):
            results[index] = result
        batch_elapsed += (time.perf_counter() - batch_started) * 1000
    if digit_indices:
        batch_started = time.perf_counter()
        decoded = recognize_digit_items_batch(image, [regions[index] for index in digit_indices],
                                               max_width=max(48, min(160, int(request.get("batchMaxWidth", 96)))))
        for index, result in zip(digit_indices, decoded):
            results[index] = result
        batch_elapsed += (time.perf_counter() - batch_started) * 1000
    timings["nodeOcrMs"] = round(batch_elapsed-(icon_context or {}).get('elapsedMs',0), 2)
    remaining = [index for index, result in enumerate(results) if result is None]
    remaining_started = time.perf_counter()
    workers = min(max(1, len(remaining)), max(1, min(2, os.cpu_count() or 1)))
    if remaining:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            decoded = list(pool.map(lambda index: recognize_one(image, regions[index]), remaining))
        for index, result in zip(remaining, decoded):
            results[index] = result
    timings["genericOcrMs"] = round((time.perf_counter() - remaining_started) * 1000, 2)
    attribute_started = time.perf_counter()
    # Fixed-grid node results already contain the MAA icon evidence from the
    # first frame. Re-running the verifier while the construction and all node
    # text strips are unchanged only repeats work; dynamic player/marker scans
    # remain independent below. A local text change invalidates this shortcut.
    reuse_static_node_evidence = bool(construction_cache_hit and not changed_node_ids
                                      and cache_entry and cache_entry.get('nodeResults'))
    icon_review = {'mode': 'cached' if reuse_static_node_evidence else icon_mode,
                   'sourcePitch': source_pitch, 'reviewed': 0, 'changed': 0,
                   'cached': reuse_static_node_evidence}
    if not reuse_static_node_evidence and icon_mode != 'off':
        icon_review = verify_nodes(image,results,node_centers,node_pitch,icon_mode,
                                   (icon_context or {}).get('observations'))
        icon_review['sourcePitch'] = source_pitch
    elif (not reuse_static_node_evidence and requested_icon_mode == 'auto'
          and os.environ.get('LCB_HIGHRES_ICON_REVIEW', '1') == '1'):
        icon_review = verify_nodes(image, results, node_centers, node_pitch, 'fuse')
        icon_review.update(sourcePitch=source_pitch, experimentalHighResolution=True)
    icon_review.update(schedule=icon_schedule,skippedFallbacks=(icon_context or {}).get('skippedFallbacks',0))
    timings['iconPrimaryMs'] = round((icon_context or {}).get('elapsedMs',0),2)
    timings['iconReviewMs'] = round((time.perf_counter()-attribute_started)*1000,2)
    # The player sprite frequently covers the text strip of its current node.
    # Keep player localization independent, then allow strong local icon
    # evidence to repair only that one semantic.  In particular, 秘境行商 and
    # 误入奇境 have similar silhouettes; colour-aware scrap-shop evidence is
    # more reliable than the occluded OCR text, but must still be close to the
    # portal candidate and pass an absolute floor.
    player_node_semantic_repair = None
    player_matches = (player_scan or {}).get('matches') or []
    player_match = next((item for item in player_matches
                         if item.get('accepted') is True
                         and float(item.get('score') or 0) >= .72
                         and float(item.get('margin') or 0) >= .02), None)
    if player_match:
        player_slot = str(player_match.get('candidateId') or '').split('-')[-2:]
        player_slot = '-'.join(player_slot) if len(player_slot) == 2 else ''
        # Candidate ids use fN-rNcN while OCR regions use node:rNcN.
        player_slot = player_slot.replace('-', '')
        player_result = next((item for item in results
                              if item and str(item.get('id') or '') == f'node:{player_slot}'), None)
        if player_result:
            icon_candidates = (player_result.get('iconEvidence') or {}).get('candidates') or []
            scrap = next((item for item in icon_candidates
                          if item.get('template') == 'scrap_shop'), None)
            portal = next((item for item in icon_candidates
                           if item.get('template') == 'portal'), None)
            scrap_score = float((scrap or {}).get('score') or 0)
            portal_score = float((portal or {}).get('score') or 0)
            raw_text = str(player_result.get('text') or
                           (player_result.get('semantic') or {}).get('raw') or '')
            if ((scrap_score >= .68 and
                 (not portal or scrap_score >= portal_score - .035)) or
                    '秘境' in raw_text):
                semantic = dict(player_result.get('semantic') or {})
                semantic.update(prediction='秘境行商', nearest='秘境行商', accepted=True)
                player_result.update(text='秘境行商', semantic=semantic,
                                     decision='player-node-icon-repair')
                player_node_semantic_repair = {
                    'nodeId': player_result.get('id'), 'semantic': 'secret_shop',
                    'displayName': '秘境行商', 'iconScore': round(scrap_score, 5),
                    'portalScore': round(portal_score, 5) if portal else None,
                    'playerScore': round(float(player_match.get('score') or 0), 5),
                    'playerMargin': round(float(player_match.get('margin') or 0), 5),
                    'reason': ('player-node OCR contains 秘境' if '秘境' in raw_text
                               else 'player-node scrap-shop icon evidence')}
    suffix_started = time.perf_counter()
    suffix_review = {'reviewed':0,'changed':0}
    if (not reuse_static_node_evidence
            and os.environ.get('LCB_OCR_SUFFIX_REVIEW','1') == '1'
            and requested_icon_mode != 'off'):
        try:
            from .ocr_suffix_review import review_suffix_conflicts
        except ImportError:
            from ocr_suffix_review import review_suffix_conflicts
        suffix_review = review_suffix_conflicts(image,results,node_centers,node_pitch)
    timings['suffixReviewMs'] = round((time.perf_counter()-suffix_started)*1000,2)
    label_review_mode = os.environ.get('LCB_SOURCE_LABEL_REVIEW','compact')
    if not reuse_static_node_evidence and label_review_mode in {'1','gated','compact'}:
        try:
            from .node_label_review import review_labels
        except ImportError:
            from node_label_review import review_labels
        label_review = review_labels(image, original_image, frame_transform, results,
                                     node_centers, node_pitch, lexicon, recognize_crops_batch,
                                     mode='broad' if label_review_mode=='1' else label_review_mode)
        icon_review['labelReview'] = label_review
        timings['labelReviewMs'] = label_review['elapsedMs']
    attribute_started = time.perf_counter()
    cached_attributes = (cache_entry or {}).get('attributes') or {}
    reuse_static_attributes = bool(reuse_static_node_evidence and cached_attributes)
    if reuse_static_attributes:
        bosses = copy.deepcopy(cached_attributes.get('bosses') or []) if request.get('recognizeBosses', True) else []
        core_detection = copy.deepcopy(cached_attributes.get('coreDetection')) if request.get('recognizeCore', False) else None
        realtopia_core = copy.deepcopy(cached_attributes.get('areaEffect'))
    else:
        try:
            from .node_attributes import recognize_bosses, recognize_core
        except ImportError:
            from node_attributes import recognize_bosses, recognize_core
        bosses = recognize_bosses(image, results, node_centers, node_pitch) if request.get('recognizeBosses', True) else []
        core_detection = recognize_core(image, node_centers, node_pitch) if request.get('recognizeCore', False) else None
        realtopia_core = (core_detection if core_detection and core_detection.get('nodeId') else
                         detect_realtopia_core(image, results, node_centers, node_pitch))
    timings['attributesMs'] = round((time.perf_counter()-attribute_started)*1000, 2)
    # Cache only the completed semantic result.  The previous implementation
    # wrote nodeResults before icon/suffix/label review and before the player
    # semantic repair.  A warm frame then returned a cheaper but semantically
    # different result (for example ``作战`` instead of the icon-confirmed
    # ``紧急作战``).  Keeping this write after every static post-process makes
    # a cache hit a true semantic reuse rather than a second, weaker model.
    providers = REC_SESSION.get_providers()
    if use_static_cache and auto_construction_id:
        construction = next((item for item in request.get("constructionCatalog", [])
                             if item.get("id") == auto_construction_id), None)
        construction = registered_construction(construction, construction_ranking)
        if current_signature is None or not cache_hit:
            current_signature = static_frame_signature(image, construction)
        next_cache_entry = {
            "signature": current_signature,
            "constructionRanking": copy.deepcopy(construction_ranking),
            "autoConstructionId": auto_construction_id,
            "nodeResults": {item.get("id"): copy.deepcopy(item) for item in results
                            if item and str(item.get("id", "")).startswith("node:")},
            "dynamicResults": {item.get("id"): copy.deepcopy(item) for item in results
                               if item and not str(item.get("id", "")).startswith("node:")},
            "playerScan": copy.deepcopy(player_scan) if player_scan is not None else None,
            "attributes": {
                "bosses": copy.deepcopy(bosses),
                "coreDetection": copy.deepcopy(core_detection),
                "areaEffect": copy.deepcopy(realtopia_core),
            },
            "hits": cache_entry.get("hits", 0) + 1 if construction_cache_hit else 0,
        }
        if major_scene_change and not major_scene_confirmed and cache_entry:
            # Do not move the comparison baseline on the first map-sized jump.
            # The frame is still fully recognized for diagnostics, but a
            # second coherent frame must settle near this candidate before the
            # live tracker is allowed to discard accumulated map evidence.
            next_cache_entry = copy.deepcopy(cache_entry)
            next_cache_entry["pendingMajorSignature"] = current_signature
            next_cache_entry["hits"] = 0
        STATIC_RECOGNITION_CACHE[cache_key] = next_cache_entry
        while len(STATIC_RECOGNITION_CACHE) > STATIC_CACHE_MAX_ENTRIES:
            STATIC_RECOGNITION_CACHE.pop(next(iter(STATIC_RECOGNITION_CACHE)))
    marker_started = time.perf_counter()
    node_markers = None
    if request.get('recognizeNodeMarkers', True) and node_centers:
        try:
            from .node_marker_recognizer import recognize_node_markers
        except ImportError:
            from node_marker_recognizer import recognize_node_markers
        node_markers = recognize_node_markers(image, node_centers, node_pitch)
    timings['nodeMarkersMs'] = round((time.perf_counter()-marker_started)*1000, 2)
    domain_tiles = None
    if request.get('diagnosticDomainTiles', False):
        tile_started = time.perf_counter()
        try:
            from .domain_tile_evidence import extract_tiles
        except ImportError:
            from domain_tile_evidence import extract_tiles
        domain_tiles = extract_tiles(image, node_centers, node_pitch)
        timings['domainTilesMs'] = round((time.perf_counter()-tile_started)*1000, 2)
    domain_consensus = None
    if request.get('diagnosticDomainConsensus', False):
        consensus_started = time.perf_counter()
        try:
            from .domain_tile_consensus import analyze
        except ImportError:
            from domain_tile_consensus import analyze
        difficulty = recognize_difficulty_badge(image)
        empty_node_ids = {item.get('id') for item in results
                          if item.get('text') in {'空节点', '林间空地'}}
        domain_consensus = analyze(
            image, node_centers, node_pitch, compact=True,
            empty_node_ids=empty_node_ids,
            difficulty=difficulty.get('value') if difficulty.get('status') == 'confirmed' else None)
        domain_consensus['difficultyEvidence'] = difficulty
        timings['domainConsensusMs'] = round((time.perf_counter()-consensus_started)*1000, 2)
    map_presence = map_presence_evidence(construction_ranking, results)
    return {"requestId": request.get("requestId"), "available": True,
            "engine": "maa-paddleocr-det-rec",
            "pipelineVersion": PIPELINE_VERSION,
            "algorithm": "MAA PaddleOCR DB detector + batched rec ONNX + CTC postprocess",
            "detector": bool(DET_SESSION), "provider": providers[0] if providers else "unknown",
            "elapsedMs": round((time.perf_counter() - started) * 1000, 2),
            "batchElapsedMs": round(batch_elapsed, 2),
            "batchSize": len(direct_indices) + len(semantic_indices),
            "nodeBatchSize": len(semantic_indices), "fallbackCount": fallback_count,
            "prefilteredEmptyCount": prefiltered_count,
            # Per-frame audit evidence for the cascade.  These counts are
            # derived only from this frame's pixels and decisions; they are
            # intentionally not cached or used as a future recognition hint.
            "nodeDecisionCounts": node_decision_counts,
            "playerNodeSemanticRepair": player_node_semantic_repair,
            "iconReview": icon_review,
            "suffixReview": suffix_review,
            "normalizedTitleBarPixels": normalized_title_bar,
            "frameTransform": frame_transform,
            "nodeCenters": {key: list(value) for key, value in node_centers.items()},
            "nodeRegions": node_regions,
            "bosses": bosses, "coreDetection": core_detection,
            "nodeMarkers": node_markers,
            "domainTileEvidence": domain_tiles,
            "domainConsensusEvidence": domain_consensus,
            "batchMaxWidth": int(request.get("batchMaxWidth", 96)),
            "timings": {**timings, "totalMs": round((time.perf_counter() - started) * 1000, 2)},
            "workers": workers if remaining else 1, "results": results,
            "constructionRanking": construction_ranking,
            "mapPresence": map_presence,
            "autoConstructionId": auto_construction_id,
            "areaEffect": realtopia_core,
            "staticCache": {"enabled": use_static_cache, "hit": cache_hit,
                            "constructionHit": construction_cache_hit,
                            "key": cache_key if use_static_cache else None,
                            "hits": STATIC_RECOGNITION_CACHE.get(cache_key, {}).get("hits", 0) if use_static_cache else 0,
                            "dynamicHit": dynamic_cache_hit,
                            "changedNodeIds": changed_node_ids,
                            "playerHit": player_cache_hit,
                            "changedPlayerIds": changed_player_ids,
                            "changeClass": frame_change_class,
                            "majorSceneChange": major_scene_change,
                            "majorSceneConfirmed": major_scene_confirmed,
                            "differences": cache_differences},
            "playerScan": ({**player_scan, "elapsedMs": round(player_scan_elapsed, 2)}
                           if player_scan is not None else None)}

def main():
    for line in sys.stdin:
        if not line.strip():
            continue
        request_id = None
        try:
            request = json.loads(line)
            request_id = request.get("requestId")
            result = process(request)
        except Exception as error:
            result = {"requestId": request_id, "available": False, "engine": "maa-paddleocr-det-rec",
                      "pipelineVersion": PIPELINE_VERSION, "elapsedMs": 0, "workers": 0,
                      "results": [], "reason": str(error)}
        print(json.dumps(result, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
