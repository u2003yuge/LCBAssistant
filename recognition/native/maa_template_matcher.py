"""Fast MAA BlackFlow template matcher.

Uses cv2.matchTemplate (the same fixed-template family used by MAA's
RecognitionBridge) over candidate ROIs.  It is a stateless line-oriented
sidecar: only image pixels, template paths and explicit ROIs are accepted.
"""
import base64, json, sys, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import cv2, numpy as np

def decode(value):
    raw = base64.b64decode(value.split(',', 1)[1] if ',' in value else value)
    image = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
    if image is None: raise ValueError('无法解码截图')
    return image

def normalize_game_image(image):
    """Mirror the browser recognizer's 1280x720 auto crop."""
    h, w = image.shape[:2]
    target = 1280.0 / 720.0
    aspect = w / max(1.0, h)
    if aspect > target:
        crop_width = int(round(h * target))
        x = max(0, (w - crop_width) // 2)
        image = image[:, x:x + crop_width]
    elif aspect < target:
        crop_height = int(round(w / target))
        y = min(max(0, h - crop_height), max(0, int(round((h - crop_height) * .72))))
        image = image[y:y + crop_height, :]
    return cv2.resize(image, (1280, 720), interpolation=cv2.INTER_AREA)

def load_templates(items):
    # Image decoding dominated the old worker time because every candidate
    # reopened every template from disk. Load immutable grayscale templates
    # once per request, then parallelize only the pixel correlation work.
    loaded = []
    for item in items:
        path = str(item.get('path', ''))
        rgba = cv2.imread(path, cv2.IMREAD_UNCHANGED)
        if rgba is None:
            continue
        custom = 'node_color' in path.replace('\\', '/').lower()
        alpha = None
        if rgba.ndim == 3 and rgba.shape[2] == 4:
            alpha = rgba[:, :, 3]
            gray = cv2.cvtColor(rgba[:, :, :3], cv2.COLOR_BGR2GRAY)
            # The exported 260px node sheets contain substantial transparent
            # padding. Trim it before scaling so correlation is driven by the
            # icon artwork rather than a mostly-black canvas.
            ys, xs = np.where(alpha > 8)
            if len(xs):
                x0, x1 = int(xs.min()), int(xs.max()) + 1
                y0, y1 = int(ys.min()), int(ys.max()) + 1
                gray = gray[y0:y1, x0:x1]
                alpha = alpha[y0:y1, x0:x1]
        else:
            gray = rgba if rgba.ndim == 2 else cv2.cvtColor(rgba, cv2.COLOR_BGR2GRAY)
        if custom:
            # Canonical size matches the on-screen node glyph (roughly 50–70
            # px after 1280x720 normalization) while preserving aspect ratio.
            scale = 64.0 / max(1, max(gray.shape[:2]))
            nw = max(12, int(round(gray.shape[1] * scale)))
            nh = max(12, int(round(gray.shape[0] * scale)))
            gray = cv2.resize(gray, (nw, nh), interpolation=cv2.INTER_AREA)
            if alpha is not None:
                alpha = cv2.resize(alpha, (nw, nh), interpolation=cv2.INTER_AREA)
        loaded.append({**item, '_image': gray, '_alpha': alpha, '_custom': custom})
    return loaded

def match_one(gray, candidate, templates, threshold):
    roi = candidate.get('roi') or {}; x = max(0, int(round(roi.get('x', 0)))); y = max(0, int(round(roi.get('y', 0))))
    w = max(1, min(gray.shape[1] - x, int(round(roi.get('width', 1))))); h = max(1, min(gray.shape[0] - y, int(round(roi.get('height', 1)))))
    patch = gray[y:y+h, x:x+w]
    if patch.size == 0: return None
    best = None
    for template in templates:
        image = template['_image']
        if image is None or image.shape[0] > patch.shape[0] or image.shape[1] > patch.shape[1]: continue
        # Alpha is used as a mask for custom node_color exports. OpenCV's
        # masked normalized correlation is robust to the transparent margins
        # present in the source sheets; MAA's opaque crops retain the faster
        # CCOEFF path.
        if template.get('_custom') and template.get('_alpha') is not None and np.count_nonzero(template['_alpha'] > 12) > 8:
            mask = template['_alpha']
            result = cv2.matchTemplate(patch, image, cv2.TM_CCORR_NORMED, mask=mask)
        else:
            result = cv2.matchTemplate(patch, image, cv2.TM_CCOEFF_NORMED)
        _, score, _, location = cv2.minMaxLoc(result)
        if best is None or score > best['score']:
            best = {'candidateId': candidate.get('id', ''), 'templateId': template['id'], 'assetKey': template.get('assetKey'), 'score': float(score), 'x': x + location[0], 'y': y + location[1], 'width': int(image.shape[1]), 'height': int(image.shape[0]), 'method': 'maa-matchTemplate'}
    return best if best and best['score'] >= threshold else None

def process(req):
    started = time.perf_counter(); image = normalize_game_image(decode(req['imageDataUrl'])); gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    templates = load_templates(req.get('templates', [])); candidates = list(req.get('candidates', [])); threshold = float(req.get('threshold', .62))
    # The JS detector only forwards painted cells. Reconstruct the remaining
    # finite-grid ROIs from their row/column ids so MAA templates can confirm
    # dark or low-saturation nodes as well. This is geometry-only and does not
    # use filenames, annotations, or persistent state.
    import re
    parsed = []
    for item in candidates:
        m = re.search(r'-r(\d+)-c(\d+)$', str(item.get('id', '')))
        if not m or not item.get('roi'): continue
        roi = item['roi']; parsed.append((int(m.group(1)), int(m.group(2)), roi))
    if parsed:
        max_row = max(row for row, _, _ in parsed); max_col = max(col for _, col, _ in parsed)
        spacing_x = 101.0; spacing_y = 101.0
        centers = [(row, col, float(roi.get('x', 0)) + float(roi.get('width', 0)) / 2.0,
                    float(roi.get('y', 0)) + float(roi.get('height', 0)) / 2.0) for row, col, roi in parsed]
        origins_x = [x - (col - 1) * spacing_x for _, col, x, _ in centers]
        origins_y = [y - (row - 1) * spacing_y for row, _, _, y in centers]
        origin_x = float(np.median(origins_x)); origin_y = float(np.median(origins_y))
        known = {str(item.get('id')) for item in candidates}
        sample_roi = parsed[0][2]; rw = float(sample_roi.get('width', 80)); rh = float(sample_roi.get('height', 80))
        floor_match = re.search(r'^(f\d+)', str(parsed[0][2].get('source', '')))
        prefix_match = re.search(r'^(f\d+)-', str(candidates[0].get('id', '')))
        prefix = prefix_match.group(1) if prefix_match else 'f0'
        for row in range(1, max_row + 1):
            for col in range(1, max_col + 1):
                candidate_id = f'{prefix}-r{row}-c{col}'
                if candidate_id in known: continue
                cx = origin_x + (col - 1) * spacing_x; cy = origin_y + (row - 1) * spacing_y
                candidates.append({'id': candidate_id, 'roi': {'x': cx - rw / 2, 'y': cy - rh / 2, 'width': rw, 'height': rh}})
    workers = min(max(1, len(candidates)), max(1, min(8, 8)))
    with ThreadPoolExecutor(max_workers=workers) as pool:
        matches = [item for item in pool.map(lambda c: match_one(gray, c, templates, threshold), candidates) if item]
    return {'requestId': req.get('requestId'), 'available': True, 'engine': 'opencv-maa-template', 'algorithm': 'MAA cv::matchTemplate + alpha-masked node_color + fixed-grid ROI + worker pool', 'workers': workers, 'elapsedMs': round((time.perf_counter() - started) * 1000, 2), 'matches': matches}

for line in sys.stdin:
    if not line.strip(): continue
    try: print(json.dumps(process(json.loads(line)), ensure_ascii=False), flush=True)
    except Exception as exc: print(json.dumps({'requestId': None, 'available': False, 'engine': 'opencv-maa-template', 'algorithm': 'MAA cv::matchTemplate TM_CCOEFF_NORMED', 'workers': 0, 'elapsedMs': 0, 'matches': [], 'reason': str(exc)}, ensure_ascii=False), flush=True)
