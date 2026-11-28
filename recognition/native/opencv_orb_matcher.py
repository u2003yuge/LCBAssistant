"""Persistent OpenCV matcher for fixed-grid node ROIs.

The process accepts newline-delimited JSON requests and returns one JSON line
per request. Template descriptors are cached across frames; candidate ROIs are
processed in parallel with independent ORB/BFMatcher instances.
"""
from __future__ import annotations

import base64
import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path


ALGORITHM = "ORB + BFMatcher(Hamming) + Lowe ratio + RANSAC findHomography"
_template_cache = {}
_TEMPLATE_CACHE_MAX_ENTRIES = 128

def _prepare_pixel_template(template_image, path, preserve_resolution=False):
    """Prepare an alpha-aware template for the fast local matcher.

    Game node exports are usually 260px transparent sheets while screen ROIs
    are about 100px. Trim transparent borders and normalize the glyph to a
    compact canonical size; this prevents transparent RGB padding from winning
    correlations and keeps the operation bounded.
    """
    import cv2
    import numpy as np
    alpha = None
    if template_image.ndim == 3 and template_image.shape[2] == 4:
        alpha = template_image[:, :, 3]
        bgr = template_image[:, :, :3]
        ys, xs = np.where(alpha > 8)
        if len(xs):
            x0, x1 = int(xs.min()), int(xs.max()) + 1
            y0, y1 = int(ys.min()), int(ys.max()) + 1
            bgr = bgr[y0:y1, x0:x1]
            alpha = alpha[y0:y1, x0:x1]
    else:
        bgr = template_image
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY) if bgr.ndim == 3 else bgr
    # Some player assets (notably cursor_tip) intentionally use a solid white
    # RGB plane and carry all of their geometry in alpha.  Matching that RGB
    # plane with CCORR makes every bright map area look like a hit.  Preserve
    # the alpha silhouette as the signal when the visible plane has no useful
    # variance; ordinary coloured node templates keep their RGB luminance.
    alpha_signal = False
    if alpha is not None and float(gray.std()) < 5.0 and float(alpha.std()) > 5.0:
        gray = alpha.copy()
        alpha_signal = True
    custom = "node_color" in str(path).replace("\\", "/").lower()
    if custom and not preserve_resolution:
        scale = 64.0 / max(1, max(gray.shape[:2]))
        nw = max(12, int(round(gray.shape[1] * scale)))
        nh = max(12, int(round(gray.shape[0] * scale)))
        gray = cv2.resize(gray, (nw, nh), interpolation=cv2.INTER_AREA)
        if alpha is not None:
            alpha = cv2.resize(alpha, (nw, nh), interpolation=cv2.INTER_AREA)
    return gray, alpha, custom, alpha_signal


def decode_data_url(value: str):
    if not value.startswith("data:image/") or "," not in value:
        raise ValueError("imageDataUrl must be an image data URL")
    import cv2
    import numpy as np
    raw = base64.b64decode(value.split(",", 1)[1])
    image = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        raise ValueError("unable to decode image")
    return image


def normalize_game_image(image):
    """Match frame-normalizer.mjs before consuming normalized grid ROIs.

    Electron already sends a 1280x720 PNG, while the headless evaluator sends
    an original screenshot.  Normalising only non-canonical inputs prevents a
    second resize in the application and gives both callers the same ROI
    coordinate system.
    """
    import cv2
    height, width = image.shape[:2]
    if width == 1280 and height == 720:
        return image
    target_aspect = 1280.0 / 720.0
    aspect = width / max(1.0, height)
    if aspect > target_aspect:
        crop_width = int(round(height * target_aspect))
        x = max(0, (width - crop_width) // 2)
        image = image[:, x:x + crop_width]
    elif aspect < target_aspect:
        crop_height = int(round(width / target_aspect))
        y = min(max(0, int(round((height - crop_height) * .72))), max(0, height - crop_height))
        image = image[y:y + crop_height, :]
    return cv2.resize(image, (1280, 720), interpolation=cv2.INTER_AREA)


def _template_path(template):
    raw = template.get("absolutePath") or template.get("path")
    if not raw:
        raise ValueError("template path missing")
    path = Path(raw)
    if not path.is_absolute():
        # Requests from the renderer use project-relative paths. Resolve them
        # against the sidecar's working directory without consulting samples.
        path = Path(__file__).resolve().parents[2] / path
    return path


def _template_key(template, max_features, preserve_resolution=False):
    path = _template_path(template)
    return str(path), path.stat().st_mtime_ns, max_features, bool(preserve_resolution)


def _pixel_variants(gray, alpha):
    """Precompute the three small correlation scales used for every ROI.

    Resizing the same template once per candidate was a quiet CPU hotspot: a
    48-cell frame could resize one icon hundreds of times before the native
    matcher even entered ORB. The cached arrays are bounded by the template
    cache (128 entries) and are reused by both node and player peak scans.
    """
    import cv2
    import numpy as np
    variants = []
    for scale in (0.92, 1.0, 1.08):
        height = max(8, int(round(gray.shape[0] * scale)))
        width = max(8, int(round(gray.shape[1] * scale)))
        templ = cv2.resize(gray, (width, height), interpolation=cv2.INTER_AREA) if scale != 1.0 else gray
        alpha0 = None
        mask = None
        if alpha is not None:
            alpha0 = cv2.resize(alpha, (width, height), interpolation=cv2.INTER_AREA) if scale != 1.0 else alpha
            mask = (alpha0 > 12).astype(np.uint8) * 255
        # Keep only the correlation surface and binary mask. The resized alpha
        # plane is not consumed after mask creation and would otherwise triple
        # the per-template memory footprint.
        variants.append({"scale": scale, "gray": templ, "mask": mask})
    return variants


def prepare_templates(templates, max_features, preserve_resolution=False):
    import cv2
    import numpy as np
    orb = cv2.ORB_create(nfeatures=max_features, fastThreshold=8)
    prepared = []
    for template in templates:
        key = _template_key(template, max_features, preserve_resolution)
        cached = _template_cache.get(key)
        if cached is None:
            template_path = _template_path(template)
            if not template_path.is_file():
                continue
            template_image = cv2.imdecode(np.fromfile(template_path, dtype=np.uint8), cv2.IMREAD_UNCHANGED)
            if template_image is None:
                continue
            gray, alpha, custom, alpha_signal = _prepare_pixel_template(template_image, str(template_path), preserve_resolution=preserve_resolution)
            mask = (alpha > 8).astype(np.uint8) * 255 if alpha is not None else None
            keypoints, descriptors = orb.detectAndCompute(gray, mask)
            cached = {"keypoints": keypoints, "descriptors": descriptors, "gray": gray, "alpha": alpha, "custom": custom, "alphaSignal": alpha_signal,
                      "pixelVariants": _pixel_variants(gray, alpha)}
            _template_cache[key] = cached
            while len(_template_cache) > _TEMPLATE_CACHE_MAX_ENTRIES:
                _template_cache.pop(next(iter(_template_cache)), None)
        else:
            # Refresh insertion order for a bounded, inexpensive LRU cache.
            _template_cache.pop(key, None)
            _template_cache[key] = cached
        # Pixel correlation remains valid for flat/low-texture icons that have
        # fewer than four ORB keypoints.  Keep every decoded template and let
        # the ORB branch skip descriptor-less entries.
        prepared.append({**template, **cached})
    return prepared


def find_template(matcher, candidate, template, scene_keypoints, scene_descriptors):
    import cv2
    import numpy as np
    if template.get("descriptors") is None or scene_descriptors is None or len(scene_keypoints) < 4:
        return None
    pairs = matcher.knnMatch(template["descriptors"], scene_descriptors, k=2)
    is_player = str(template.get("assetKey", "")).startswith("player")
    ratio = 0.82 if template.get("assetKey") == "playerCursorTip" else 0.80 if is_player else 0.75
    good = [first for pair in pairs if len(pair) >= 2 for first, second in [pair] if first.distance < ratio * second.distance]
    if len(good) < 4:
        return None
    source = np.float32([template["keypoints"][item.queryIdx].pt for item in good]).reshape(-1, 1, 2)
    destination = np.float32([scene_keypoints[item.trainIdx].pt for item in good]).reshape(-1, 1, 2)
    homography, mask = cv2.findHomography(source, destination, cv2.RANSAC, 3.0)
    if homography is None or mask is None:
        return None
    inliers = int(mask.ravel().sum())
    if inliers < 4:
        return None
    roi = candidate["roi"]
    return {
        "candidateId": candidate["id"], "templateId": template["id"], "assetKey": template["assetKey"],
        "x": max(0, int(roi["x"])), "y": max(0, int(roi["y"])),
        "width": max(1, int(roi["width"])), "height": max(1, int(roi["height"])),
        "matches": len(good), "inliers": inliers,
        "score": round(inliers / max(1, len(good)), 4),
        "homography": homography.round(5).tolist()
    }

def find_pixel_template(gray_patch, candidate, template):
    """Return a local multi-scale normalized-correlation result."""
    import cv2
    import numpy as np
    source = template.get("gray")
    if source is None or gray_patch.size == 0:
        return None
    best = None
    variants = template.get("pixelVariants") or [{"scale": scale, "gray": source, "alpha": template.get("alpha"), "mask": None} for scale in (1.0,)]
    for variant in variants:
        scale = variant["scale"]
        templ = variant["gray"]
        height, width = templ.shape[:2]
        if height > gray_patch.shape[0] or width > gray_patch.shape[1]:
            continue
        mask = variant.get("mask")
        try:
            if mask is not None and int(np.count_nonzero(mask)) > 8:
                result = masked_zero_mean_ncc(gray_patch, templ, mask)
            else:
                result = cv2.matchTemplate(gray_patch, templ, cv2.TM_CCOEFF_NORMED)
        except cv2.error:
            result = cv2.matchTemplate(gray_patch, templ, cv2.TM_CCOEFF_NORMED)
        _, score, _, location = cv2.minMaxLoc(result)
        value = {"candidateId": candidate["id"], "templateId": template["id"], "assetKey": template.get("assetKey"), "x": int(candidate["roi"]["x"]) + location[0], "y": int(candidate["roi"]["y"]) + location[1], "width": width, "height": height, "matches": 0, "inliers": 0, "score": round(float(score), 4), "method": "maa-node_color-ncc" if template.get("custom") else "maa-matchTemplate", "scale": scale}
        if best is None or value["score"] > best["score"]:
            best = value
    return best


def masked_zero_mean_ncc(image, template, mask):
    """Compute alpha-aware zero-mean NCC using OpenCV primitives.

    ``TM_CCORR_NORMED`` is biased for sparse alpha masks and nearly constant
    white RGBA exports.  The weighted sums below implement the masked NCC
    numerator/denominator without a Python loop over windows, so the player
    scan remains suitable for the fixed-grid fast path.
    """
    import cv2
    import numpy as np
    image = image.astype(np.float32, copy=False)
    template = template.astype(np.float32, copy=False)
    weights = (mask.astype(np.float32, copy=False) / 255.0)
    area = float(weights.sum())
    if area <= 1.0:
        return cv2.matchTemplate(image, template, cv2.TM_CCOEFF_NORMED)
    weighted_template = template * weights
    sum_t = float(weighted_template.sum())
    sum_t2 = float((template * template * weights).sum())
    var_t = max(1e-6, sum_t2 - sum_t * sum_t / area)
    sum_i = cv2.matchTemplate(image, weights, cv2.TM_CCORR)
    sum_i2 = cv2.matchTemplate(image * image, weights, cv2.TM_CCORR)
    sum_it = cv2.matchTemplate(image, weighted_template, cv2.TM_CCORR)
    numerator = sum_it - sum_i * (sum_t / area)
    variance_i = np.maximum(sum_i2 - (sum_i * sum_i) / area, 1e-6)
    denominator = np.sqrt(variance_i * var_t)
    return numerator / denominator


def match_candidate(gray, candidate, prepared_templates, max_features, accept_threshold=0.58, force_orb=False):
    import cv2
    roi = candidate["roi"]
    x, y = max(0, int(roi["x"])), max(0, int(roi["y"]))
    patch = gray[y:y + max(1, int(roi["height"])), x:x + max(1, int(roi["width"]))]
    if patch.size == 0:
        return []
    orb = cv2.ORB_create(nfeatures=max_features, fastThreshold=8)
    matcher = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=False)
    scene_keypoints, scene_descriptors = orb.detectAndCompute(patch, None)
    best = None
    pixel_best = None
    pixel_scores = []
    player_matches = {}
    # First pass: cheap pixel correlation over non-player node templates.
    for template in prepared_templates:
        is_player = str(template.get("assetKey", "")).startswith("player")
        pixel = None if is_player else find_pixel_template(patch, candidate, template)
        if pixel:
            pixel_scores.append(pixel)
            if pixel_best is None or pixel["score"] > pixel_best["score"]:
                pixel_best = pixel
    pixel_scores.sort(key=lambda item: item["score"], reverse=True)
    second_score = pixel_scores[1]["score"] if len(pixel_scores) > 1 else 0.0
    margin = (pixel_best["score"] - second_score) if pixel_best else 0.0
    # A high score with a meaningful Top-2 margin is decisive.  Ambiguous
    # same-colour icons fall through to ORB instead of being accepted solely
    # because one template happened to correlate slightly better.
    # The caller controls the acceptance gate.  The previous fixed .64/.035
    # gate was tuned for a small hand-picked candidate set and discarded most
    # valid fixed-grid cells.  Keep a modest margin so same-colour aliases are
    # still sent through ORB, while allowing the MAA crops to pass at .58.
    strong_pixel = (not force_orb) and pixel_best is not None and pixel_best["score"] >= max(0.45, accept_threshold) and margin >= 0.018
    # Second pass: player markers always use feature verification; ordinary
    # templates invoke ORB only when the faster normalized correlation did not
    # produce a decisive result.
    for template in prepared_templates:
        is_player = str(template.get("assetKey", "")).startswith("player")
        if strong_pixel and not is_player:
            continue
        found = find_template(matcher, candidate, template, scene_keypoints, scene_descriptors)
        if not found:
            continue
        if str(template.get("assetKey", "")).startswith("player"):
            key = template["assetKey"]
            previous = player_matches.get(key)
            if previous is None or (found["inliers"], found["score"]) > (previous["inliers"], previous["score"]):
                player_matches[key] = found
        elif best is None or (found["inliers"], found["score"]) > (best["inliers"], best["score"]):
            best = found
    # Pixel templates are the primary signal for this project. ORB is retained
    # as a structural confirmation only when the template result is weak or
    # ambiguous; this avoids spending feature-matching time on every easy ROI.
    if strong_pixel:
        pixel_best["margin"] = round(float(margin), 4)
        pixel_best["evidence"] = "pixel-template"
        pixel_best["accepted"] = True
        return [pixel_best] + list(player_matches.values())
    if best is not None:
        best["accepted"] = bool(best.get("score", 0) >= accept_threshold)
        # Preserve the best weak result for diagnostics, but let the caller
        # decide whether an unaccepted result may replace a semantic label.
        best["margin"] = round(float(margin), 4)
        return [best] + list(player_matches.values())
    # Return a weak pixel winner for diagnostics when no ORB geometry exists.
    # The caller can ignore `accepted=false`; retaining it makes threshold and
    # ROI problems measurable instead of silently looking like a missed node.
    if pixel_best is not None and not force_orb:
        pixel_best["margin"] = round(float(margin), 4)
        pixel_best["accepted"] = False
        return [pixel_best] + list(player_matches.values())
    return list(player_matches.values())


def match_player_scan(gray, candidate, prepared_templates, accept_threshold=0.58, fixed_scale=False):
    """Locate only cursor/focus templates inside a map ROI.

    Player art is intentionally processed in a separate request.  It never
    competes with node icons, and the returned location is later snapped to
    the selected construction's fixed grid by the caller.
    """
    import cv2
    roi = candidate["roi"]
    x, y = max(0, int(roi["x"])), max(0, int(roi["y"]))
    patch = gray[y:y + max(1, int(roi["height"])), x:x + max(1, int(roi["width"]))]
    if patch.size == 0:
        return []
    scores = []
    for template in prepared_templates:
        if not str(template.get("assetKey", "")).startswith("player"):
            continue
        if fixed_scale:
            source = template.get("gray")
            if source is None or source.shape[0] > patch.shape[0] or source.shape[1] > patch.shape[1]:
                continue
            alpha = template.get("alpha")
            if alpha is not None and int((alpha > 12).sum()) > 8:
                result = masked_zero_mean_ncc(patch, source, (alpha > 12).astype("uint8") * 255)
            else:
                result = cv2.matchTemplate(patch, source, cv2.TM_CCOEFF_NORMED)
            _, score, _, location = cv2.minMaxLoc(result)
            match = {"candidateId": candidate["id"], "templateId": template["id"],
                     "assetKey": template.get("assetKey"),
                     "x": int(candidate["roi"]["x"]) + location[0],
                     "y": int(candidate["roi"]["y"]) + location[1],
                     "width": source.shape[1], "height": source.shape[0],
                     "matches": 0, "inliers": 0, "score": round(float(score), 4),
                     "method": "player-fixed-scale-template", "scale": 1.0}
        else:
            match = find_pixel_template(patch, candidate, template)
        if match is not None:
            scores.append(match)
    scores.sort(key=lambda item: item["score"], reverse=True)
    if not scores:
        return []
    best = scores[0]
    second = scores[1]["score"] if len(scores) > 1 else 0.0
    best["margin"] = round(float(best["score"] - second), 4)
    best["accepted"] = bool(best["score"] >= max(.48, accept_threshold) and best["margin"] >= .012)
    best["method"] = "player-alpha-template"
    best["topCandidates"] = [{"assetKey": item.get("assetKey"), "score": item.get("score")} for item in scores[:3]]
    return [best]


def _player_map_peaks(gray, candidate, prepared_templates, limit_per_template=3):
    """Find a few marker hypotheses over the map before local confirmation.

    A full six-template scan of the map costs far more than all fixed-node
    classification combined.  Cursor tip, current marker, and focus art are
    sufficiently distinctive to nominate grid cells.  The complete player
    template set is then evaluated only around those cells.
    """
    import cv2
    import numpy as np
    roi = candidate["roi"]
    x, y = max(0, int(roi["x"])), max(0, int(roi["y"]))
    patch = gray[y:y + max(1, int(roi["height"])), x:x + max(1, int(roi["width"]))]
    if patch.size == 0:
        return []
    # The full player set still participates in the local confirmation pass.
    # These three have the least overlap with ordinary node artwork and HUD.
    map_keys = {"playerCursorTip", "playerCurrentMarker", "playerFocus"}
    peaks = []
    for template in prepared_templates:
        if template.get("assetKey") not in map_keys:
            continue
        source = template.get("gray")
        if source is None:
            continue
        variants = template.get("pixelVariants") or [{"scale": 1.0, "gray": source, "alpha": template.get("alpha"), "mask": None}]
        for variant in variants:
            scale = variant["scale"]
            templ = variant["gray"]
            height, width = templ.shape[:2]
            if height > patch.shape[0] or width > patch.shape[1]:
                continue
            mask = variant.get("mask")
            try:
                result = (masked_zero_mean_ncc(patch, templ, mask)
                          if mask is not None and int(np.count_nonzero(mask)) > 8
                          else cv2.matchTemplate(patch, templ, cv2.TM_CCOEFF_NORMED))
            except cv2.error:
                result = cv2.matchTemplate(patch, templ, cv2.TM_CCOEFF_NORMED)
            # Masked correlation can contain NaNs where the denominator is
            # zero.  Treat those as non-candidates before non-max suppression.
            working = np.nan_to_num(result.copy(), nan=-1.0, posinf=-1.0, neginf=-1.0)
            suppress_x = max(24, width // 2)
            suppress_y = max(24, height // 2)
            for _ in range(limit_per_template):
                _, score, _, location = cv2.minMaxLoc(working)
                if score < .35:
                    break
                px, py = int(location[0]), int(location[1])
                peaks.append({
                    "assetKey": template.get("assetKey"), "score": round(float(score), 4),
                    "x": x + px, "y": y + py, "width": width, "height": height,
                    "centerX": x + px + width / 2.0, "centerY": y + py + height / 2.0,
                })
                x0, x1 = max(0, px - suppress_x), min(working.shape[1], px + suppress_x + 1)
                y0, y1 = max(0, py - suppress_y), min(working.shape[0], py + suppress_y + 1)
                working[y0:y1, x0:x1] = -1.0
    peaks.sort(key=lambda item: item["score"], reverse=True)
    return peaks


def _local_player_candidates(peaks, candidates, max_candidates=8):
    """Snap coarse map peaks to fixed-grid cells and widen only those ROIs."""
    local = []
    seen = set()
    grid = [item for item in candidates if item.get("id") != "player-map-region"]
    for peak in peaks:
        if not grid:
            break
        nearest = min(
            grid,
            key=lambda item: (float(item["roi"].get("x", 0)) + float(item["roi"].get("width", 0)) / 2.0 - peak["centerX"]) ** 2
            + (float(item["roi"].get("y", 0)) + float(item["roi"].get("height", 0)) / 2.0 - peak["centerY"]) ** 2,
        )
        candidate_id = nearest.get("id")
        if candidate_id in seen:
            continue
        seen.add(candidate_id)
        roi = nearest["roi"]
        # Marker tips can sit above the icon centre.  A bounded pad keeps the
        # confirmation search tolerant to that visual offset.
        local.append({"id": candidate_id, "roi": {
            "x": max(0, int(roi.get("x", 0)) - 32), "y": max(0, int(roi.get("y", 0)) - 38),
            "width": int(roi.get("width", 0)) + 64, "height": int(roi.get("height", 0)) + 72,
        }})
        if len(local) >= max_candidates:
            break
    return local


def _focus_ring_scores(gray, candidates):
    """Return a geometry score for the white focus ring near each grid cell.

    ``icon_empty_node_focus_view`` contains the whole node artwork, so direct
    correlation is easily distracted by the underlying icon.  The active
    location, however, adds a small crisp ring at a stable offset from the
    grid centre.  One Hough pass over the map makes that cue available to all
    cells without an ROI x template loop.  Missing/ambiguous circles simply
    contribute zero and leave template evidence in control.
    """
    import cv2
    import numpy as np
    if gray is None or gray.size == 0 or not candidates:
        return {}
    xs = [int(item.get("roi", {}).get("x", 0)) for item in candidates]
    ys = [int(item.get("roi", {}).get("y", 0)) for item in candidates]
    x0, y0 = max(0, min(xs) - 72), max(0, min(ys) - 72)
    x1 = min(gray.shape[1], max(int(item.get("roi", {}).get("x", 0))
                               + int(item.get("roi", {}).get("width", 0)) + 72
                               for item in candidates))
    y1 = min(gray.shape[0], max(int(item.get("roi", {}).get("y", 0))
                               + int(item.get("roi", {}).get("height", 0)) + 72
                               for item in candidates))
    crop = gray[y0:y1, x0:x1]
    if crop.size == 0:
        return {}
    try:
        circles = cv2.HoughCircles(crop, cv2.HOUGH_GRADIENT, dp=1.0,
                                   minDist=15, param1=80, param2=18,
                                   minRadius=7, maxRadius=14)
    except cv2.error:
        circles = None
    if circles is None:
        return {}
    values = np.asarray(circles[0], dtype=np.float32)
    scores = {}
    for item in candidates:
        roi = item.get("roi", {})
        cx = float(roi.get("x", 0)) + float(roi.get("width", 0)) / 2.0
        cy = float(roi.get("y", 0)) + float(roi.get("height", 0)) / 2.0
        # The ring is drawn above/right of the node centre in the game UI.
        target = np.array([cx + 18.0 - x0, cy - 18.0 - y0], np.float32)
        distances = np.linalg.norm(values[:, :2] - target[None, :], axis=1)
        distance = float(np.min(distances)) if len(distances) else 999.0
        scores[item.get("id")] = float(np.exp(-distance / 8.0)) if distance < 32.0 else 0.0
    return scores


def scan_player_candidates(gray, candidates, prepared_templates, accept_threshold=0.48):
    """Use a map-level coarse pass followed by fixed-grid confirmation."""
    if not candidates:
        return []
    map_candidates = [item for item in candidates if item.get("id") == "player-map-region"]
    grid_candidates = [item for item in candidates if item.get("id") != "player-map-region"]
    # A focus ring is already a compact, grid-aligned template after asset
    # normalisation.  Scanning every valid cell is both cheaper and more
    # reliable than letting a large map-level peak suppress the true ring
    # (the old coarse pass could keep a visually similar node and discard the
    # correct cell before confirmation).  Retain the peak path for legacy
    # marker-only requests where the full grid scan would be less selective.
    has_focus = any(item.get("assetKey") == "playerFocus" for item in prepared_templates)
    ring_scores = _focus_ring_scores(gray, grid_candidates) if has_focus else {}
    peaks = []
    if has_focus:
        strong_ring_ids = {key for key, value in ring_scores.items() if value >= 0.85}
        if strong_ring_ids:
            # A crisp ring is already a highly selective proposal.  Confirm
            # only those cells and avoid scanning every grid ROI with the
            # larger focus sheet.
            local_candidates = [item for item in grid_candidates
                                if item.get("id") in strong_ring_ids]
            # Compete the complete focus ring with the compact current-marker
            # sprite.  The ring is useful on empty cells, while the marker
            # has a much higher signal-to-noise ratio on populated cells.
            scan_templates = [item for item in prepared_templates
                              if item.get("assetKey") in {"playerFocus", "playerCurrentMarker"}]
        else:
            local_candidates = grid_candidates
            scan_templates = [item for item in prepared_templates
                              if item.get("assetKey") == "playerCurrentMarker"] or prepared_templates
    else:
        for item in map_candidates:
            peaks.extend(_player_map_peaks(gray, item, prepared_templates))
        local_candidates = _local_player_candidates(peaks, grid_candidates)
        scan_templates = prepared_templates
    # A request without a map rectangle remains supported for the desktop
    # API. Limit its fallback to prevent a lost map ROI from creating a tail
    # latency regression on every captured frame.
    if not local_candidates:
        # With a selected construction the grid itself is the strongest prior.
        # Scan every valid cell at the cheap fixed scale instead of truncating
        # to the first 12 rows, which made player detection depend on row order.
        local_candidates = grid_candidates
    workers = min(len(local_candidates), max(1, min(8, os.cpu_count() or 1)))
    matcher = lambda item: match_player_scan(gray, item, scan_templates, accept_threshold)
    if workers > 1:
        with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="lcb-player") as executor:
            groups = list(executor.map(matcher, local_candidates))
    else:
        groups = [matcher(item) for item in local_candidates]
    scores = [match for group in groups for match in group]
    # Focus artwork is location-specific; give it a small deterministic tie
    # break over the legacy opaque marker without changing the reported raw
    # correlation score.  This prevents a bright marker sprite elsewhere in
    # the map from winning by a few thousandths.
    for item in scores:
        ring = float(ring_scores.get(item.get("candidateId"), 0.0))
        item["focusRingScore"] = round(ring, 4)
        item["selectionScore"] = float(item.get("score", 0.0))
        if item.get("assetKey") == "playerFocus":
            # Only a near-coincident ring is location evidence.  Weak Hough
            # circles are common around ordinary glowing nodes and must not
            # displace the legacy marker score.
            item["selectionScore"] += (0.50 * ring) if ring >= 0.85 else 0.0
    scores.sort(key=lambda item: item.get("selectionScore", item.get("score", 0)), reverse=True)
    if not scores:
        return []
    best = scores[0]
    second = scores[1].get("selectionScore", scores[1].get("score", 0)) if len(scores) > 1 else 0.0
    best_selection = best.get("selectionScore", best.get("score", 0))
    best["margin"] = round(float(best_selection - second), 4)
    best["accepted"] = bool(best_selection >= max(.48, accept_threshold) and best["margin"] >= .012)
    best["topCandidates"] = [{"candidateId": item.get("candidateId"), "assetKey": item.get("assetKey"), "score": item.get("score")} for item in scores[:3]]
    best["coarseCandidates"] = len(peaks)
    best["confirmedCandidates"] = len(local_candidates)
    return [best]


def select_player_best(matches, accept_threshold=0.48):
    """Reduce per-grid marker scores to one globally margin-checked result."""
    if not matches:
        return []
    ordered = sorted(matches, key=lambda item: item.get("score", 0), reverse=True)
    best = dict(ordered[0])
    second = ordered[1].get("score", 0) if len(ordered) > 1 else 0.0
    best["margin"] = round(float(best.get("score", 0) - second), 4)
    best["accepted"] = bool(best.get("score", 0) >= max(.48, accept_threshold)
                            and best["margin"] >= .012)
    best["topCandidates"] = [{"candidateId": item.get("candidateId"),
                              "assetKey": item.get("assetKey"),
                              "score": item.get("score")} for item in ordered[:3]]
    return [best]


def process_request(request):
    started = time.perf_counter()
    request_id = request.get("requestId")
    try:
        import cv2
        image = normalize_game_image(decode_data_url(request["imageDataUrl"]))
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        max_features = max(200, min(2000, int(request.get("maxFeatures", 600))))
        force_orb = bool(request.get("forceOrb", False))
        prepared_templates = prepare_templates(request.get("templates", []), max_features, preserve_resolution=force_orb)
        candidates = request.get("candidates", [])
        accept_threshold = float(request.get("threshold", 0.58))
        requested_workers = max(1, int(request.get("workerCount", 8)))
        workers = min(len(candidates), max(1, min(requested_workers, os.cpu_count() or 1)))
        player_only = bool(request.get("playerOnly", False))
        # Focus-aware player requests use the same one-pass geometry-assisted
        # scanner as the unified OCR path.  Marker-only callers retain the
        # historical per-cell matcher for API compatibility.
        focus_player = player_only and any(item.get("assetKey") == "playerFocus"
                                           for item in prepared_templates)
        if focus_player:
            matches = scan_player_candidates(gray, candidates, prepared_templates,
                                             accept_threshold)
        else:
            matcher = (lambda item: match_player_scan(gray, item, prepared_templates, accept_threshold,
                                                       fixed_scale=bool(request.get("fastPlayerGrid", False)))) if player_only else (lambda item: match_candidate(gray, item, prepared_templates, max_features, accept_threshold, force_orb))
            if workers > 1:
                with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="lcb-orb") as executor:
                    groups = list(executor.map(matcher, candidates))
            else:
                groups = [matcher(item) for item in candidates]
            matches = [match for group in groups for match in group]
            if player_only:
                matches = select_player_best(matches, accept_threshold)
        # A normal node request may carry a separate player template group.
        # Decode and normalize the frame only once, then scan the player ROI in
        # the same sidecar turn. This prevents a second queued request from
        # inflating P95 or timing out after a large node batch.
        player_scan = None
        player_elapsed = None
        if not player_only and request.get("playerTemplates") and request.get("playerCandidates"):
            player_started = time.perf_counter()
            player_templates = prepare_templates(request.get("playerTemplates", []), max_features)
            player_candidates = list(request.get("playerCandidates", []))
            player_region = request.get("playerRegion")
            if isinstance(player_region, dict) and all(key in player_region for key in ("x", "y", "width", "height")):
                if int(player_region["width"]) > 0 and int(player_region["height"]) > 0:
                    player_candidates.append({"id": "player-map-region", "roi": player_region})
            player_scan = scan_player_candidates(gray, player_candidates, player_templates, float(request.get("playerThreshold", .48)))
            player_elapsed = round((time.perf_counter() - player_started) * 1000, 2)
        elapsed = round((time.perf_counter() - started) * 1000, 2)
        algorithm = ("Player fixed-scale grid template scan" if player_only and request.get("fastPlayerGrid")
                     else "Player alpha-aware multi-scale template scan" if player_only
                     else ("ORB + BFMatcher(Hamming) + Lowe ratio + RANSAC findHomography (forced diagnostic pass)" if force_orb else "MAA masked multi-scale template matching + ORB/BFMatcher(Hamming)/Lowe/RANSAC fallback"))
        result = {"requestId": request_id, "available": True, "engine": "opencv-hybrid", "algorithm": algorithm, "elapsedMs": elapsed, "templateMatchMs": elapsed, "workers": workers, "templateCacheSize": len(_template_cache), "matches": matches}
        if player_scan is not None:
            result["playerScan"] = {"matches": player_scan, "elapsedMs": player_elapsed, "algorithm": "two-stage-player-alpha-template"}
        return result
    except Exception as error:
        elapsed = round((time.perf_counter() - started) * 1000, 2)
        return {"requestId": request_id, "available": False, "engine": "canvas-fallback", "algorithm": ALGORITHM, "elapsedMs": elapsed, "templateMatchMs": 0, "matches": [], "reason": str(error)}


def main():
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    for line in sys.stdin:
        if not line.strip():
            continue
        try:
            response = process_request(json.loads(line))
        except Exception as error:
            response = {"available": False, "engine": "canvas-fallback", "algorithm": ALGORITHM, "elapsedMs": 0, "templateMatchMs": 0, "matches": [], "reason": str(error)}
        sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
