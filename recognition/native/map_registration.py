"""Estimate a map lattice from empty-node pixels, independently of topology.

Template/geometry caches contain only shipped assets, never frame predictions.
All returned rectangles use normalized-frame coordinates and exclusive ends.
"""
from functools import lru_cache
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path

import cv2
import numpy as np

SEARCH_ROI = (16, 55, 1248, 560)


@lru_cache(maxsize=4)
def anchor_executor(workers):
    return ThreadPoolExecutor(max_workers=workers, thread_name_prefix='grid-anchor')


@lru_cache(maxsize=1)
def empty_templates():
    # In packaged builds the model path points at the external cv/assets tree.
    rec_model = os.environ.get('LCB_PADDLEOCR_REC')
    path = (Path(rec_model).parents[3] / 'maa/blackflow/empty.png' if rec_model else
            Path(__file__).resolve().parents[2] / 'assets/recognition/maa/blackflow/empty.png')
    if not path.exists():
        path = Path.cwd() / 'assets/recognition/maa/blackflow/empty.png'
    if not path.is_file():
        return ()
    template = cv2.imdecode(np.fromfile(path, dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
    if template is None:
        return ()
    return tuple(cv2.resize(template, (size, size)) for size in (13, 17, 21, 25, 31, 9, 11))


def empty_anchors(image):
    x, y, w, h = SEARCH_ROI
    gray = cv2.cvtColor(image[y:y+h, x:x+w], cv2.COLOR_BGR2GRAY)
    def scan(template):
        size = template.shape[0]
        scores = cv2.matchTemplate(gray, template, cv2.TM_CCOEFF_NORMED)
        peaks = cv2.dilate(scores, np.ones((13, 13), np.uint8))
        yy, xx = np.where((scores >= (.82 if size < 13 else .70)) & (scores == peaks))
        return [(float(scores[cy, cx]), cx+x+size/2, cy+y+size/2, size)
                for cx, cy in zip(xx, yy)]
    try:
        workers = max(1, min(4, int(os.environ.get('LCB_ANCHOR_WORKERS', '4'))))
    except ValueError:
        workers = 4
    templates = empty_templates()
    regular = [template for template in templates if template.shape[0] >= 13]
    batches = (map(scan, regular) if workers == 1 else anchor_executor(workers).map(scan, regular))
    matches = [match for batch in batches for match in batch]
    # Preserve the sequential fallback condition, including the first tiny
    # scale satisfying it. Parallelism must not change the candidate set.
    for template in templates:
        if template.shape[0] < 13 and len(matches) < 5:
            matches.extend(scan(template))
    kept = []
    for score, cx, cy, size in sorted(matches, reverse=True):
        if all((cx-a['center'][0])**2 + (cy-a['center'][1])**2 > 12**2 for a in kept):
            kept.append({'center': [cx, cy], 'score': score, 'size': size,
                         'box': [cx-size/2, cy-size/2, cx+size/2, cy+size/2]})
    return kept[:100]


def lattice_models(anchors, image_shape=(720, 1280)):
    if len(anchors) < 3:
        return []
    points = np.asarray([a['center'] for a in anchors], np.float32)
    weights = np.asarray([a['score'] for a in anchors])
    trials = []
    # Icon size bounds harmonic aliases; pairwise distances propose actual
    # spacings. Neither pitch nor phase is tied to a capture resolution.
    sizes = [a['size'] for a in anchors if a.get('size') and not a.get('kind')]
    icon_size = float(np.median(sizes)) if sizes else min(image_shape[:2])*.025
    low, high = max(24., icon_size*3.2), min(max(image_shape[:2])*.32, icon_size*12.)
    deltas = np.abs(points[:, None, :]-points[None, :, :]).ravel()
    proposals = (deltas[:, None]/np.arange(1, 11)[None, :]).ravel()
    proposals = proposals[(proposals >= low) & (proposals <= high)]
    steps = np.unique(np.round(proposals*2)/2)
    if not len(steps):
        return []
    for reference in points:
        delta = points[None, :, :] - reference
        residual = delta - np.rint(delta / steps[:, None, None]) * steps[:, None, None]
        agreement = np.exp(-np.sum(residual**2, axis=2) / 18.)
        score = np.sum(agreement * weights, axis=1)
        for index in np.argsort(score)[-4:]:
            trials.append((float(score[index]), float(steps[index]), reference))
    models = []
    for score, step, origin in sorted(trials, key=lambda t: t[0], reverse=True):
        if any(abs(step-m['step']) < 7 for m in models):
            continue
        grid = np.rint((points-origin) / step)
        good = np.max(np.abs(points-origin-grid*step), axis=1) < 4.5
        if np.count_nonzero(good) < 3:
            continue
        # Joint least squares preserves square cells and refines subpixel phase.
        p, g = points[good], grid[good]
        matrix = np.zeros((2*len(p), 3), np.float64)
        matrix[0::2, 0], matrix[1::2, 1] = 1, 1
        matrix[0::2, 2], matrix[1::2, 2] = g[:, 0], g[:, 1]
        ox, oy, fitted_step = np.linalg.lstsq(matrix, p.ravel(), rcond=None)[0]
        if not low <= fitted_step <= high:
            continue
        models.append({'origin': [float(ox), float(oy)], 'step': float(fitted_step),
                       'support': int(np.count_nonzero(good)), 'score': score})
        if len(models) == 2:
            break
    return models


def registration_anchors(image):
    anchors = empty_anchors(image)
    if len(anchors) >= 5:
        return anchors
    x, y, w, h = SEARCH_ROI
    hsv = cv2.cvtColor(image[y:y+h, x:x+w], cv2.COLOR_BGR2HSV)
    mask = ((((hsv[:,:,0] >= 75) & (hsv[:,:,0] <= 103)) |
             ((hsv[:,:,0] >= 132) & (hsv[:,:,0] <= 169))) &
            (hsv[:,:,1] > 75) & (hsv[:,:,2] > 55)).astype(np.uint8)*255
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((9,9),np.uint8))
    count, _, stats, _ = cv2.connectedComponentsWithStats(mask)
    colored = []
    for i in range(1,count):
        bx, by, bw, bh, area = stats[i]
        if 15 <= bw <= 90 and 15 <= bh <= 90 and .60 < bw/bh < 1.7 and area > 120:
            cx, cy = bx+bw/2+x, by+bh/2+y
            if cy < 135 or (cx > 1100 and cy < 230) or cy > 570:
                continue
            colored.append({'center': [float(cx),float(cy)], 'score': .6, 'kind': 'color-component',
                            'size': int(max(bw,bh)), 'box': [int(bx+x),int(by+y),int(bx+x+bw),int(by+y+bh)]})
    if len(colored) >= 4:
        return anchors+colored
    gray = cv2.cvtColor(image[y:y+h, x:x+w], cv2.COLOR_BGR2GRAY)
    circles = cv2.HoughCircles(cv2.GaussianBlur(gray, (3, 3), 0),
                              cv2.HOUGH_GRADIENT, 1, 25, param1=100,
                              param2=22, minRadius=5, maxRadius=42)
    if circles is not None:
        for cx, cy, radius in circles[0]:
            cx, cy, radius = float(cx+x), float(cy+y), float(radius)
            if cx > 1150 and cy < 195:
                continue
            if all((cx-a['center'][0])**2+(cy-a['center'][1])**2 > 20**2 for a in anchors):
                anchors.append({'center': [cx, cy], 'score': .45, 'size': radius*2,
                                'kind': 'hough-circle',
                                'box': [cx-radius, cy-radius, cx+radius, cy+radius]})
    return anchors


def model_has_full_seed(model, rows, columns):
    """Test phase-aware full-grid feasibility using the actual proposal bounds."""
    ox, oy = model['origin']
    step = model['step']
    return (any(30 <= ox+i*step <= 1245-(columns-1)*step for i in range(-12,13))
            and any(65 <= oy+i*step <= 580-(rows-1)*step for i in range(-7,8)))


def seed_candidates(models, rows, columns, legacy, anchors=(), partial=False, retain_scales=False):
    candidates = []
    expansion = os.environ.get('LCB_SCALE_EXPANSION','needed')
    if expansion not in {'needed','all'}:
        raise ValueError('LCB_SCALE_EXPANSION must be needed or all')
    expand = (retain_scales and (expansion == 'all' or
              any(not model_has_full_seed(model, rows, columns) for model in models)))
    if partial == 'auto' and len(models) > 1 and (expand or os.environ.get('LCB_PARTIAL_MULTI_SCALE', '0') == '1'):
        for model in models:
            candidates.extend(seed_candidates([model], rows, columns, legacy, anchors, partial='auto'))
        # Keep each independently fitted scale represented; do not let a
        # half-pitch alias suppress the partial candidate of the true scale.
        return candidates
    for model in models:
        ox, oy = model['origin']
        s = model['step']
        for ix in range(-12, 13):
            x = ox + ix*s
            if not ((30-(columns-2)*s if partial is True else 30) <= x <=
                    (1245-s if partial is True else 1245-(columns-1)*s)):
                continue
            for iy in range(-7, 8):
                y = oy + iy*s
                if (65-(rows-2)*s if partial is True else 65) <= y <= (580-s if partial is True else 580-(rows-1)*s):
                    candidates.append((x, y, s, s))
    if not candidates and models and partial == 'auto':
        return seed_candidates(models, rows, columns, legacy, anchors, partial=True)
    if not candidates:
        candidates.append(legacy)
    if anchors and len(candidates) > 4:
        points = np.asarray([a['center'] for a in anchors])
        weights = np.asarray([a['score'] for a in anchors])
        def support(seed):
            slots = np.rint((points-np.asarray(seed[:2]))/np.asarray(seed[2:]))
            residual = np.linalg.norm(points-np.asarray(seed[:2])-slots*np.asarray(seed[2:]), axis=1)
            valid = ((slots[:, 0] >= 0) & (slots[:, 0] < columns)
                     & (slots[:, 1] >= 0) & (slots[:, 1] < rows))
            return float(np.sum(weights*valid*np.exp(-residual**2/32.)))
        scored = sorted(((support(seed), seed) for seed in candidates), key=lambda item: item[0], reverse=True)
        if os.environ.get('LCB_GRID_SEED_TIES','1') == '1':
            # Sparse anchors can equally support several origins. Leave the
            # tie to occupancy/road evidence instead of enumeration order.
            cutoff = scored[3][0]
            candidates = [seed for score, seed in scored if score >= cutoff-1e-6]
        else:
            candidates = [seed for _, seed in scored[:4]]
    return candidates


def map_bounds(seed, rows, columns, image_shape):
    ox, oy, sx, sy = seed
    margin = max(40, .42*max(sx, sy))
    x0, y0 = max(0, int(ox-margin)), max(0, int(oy-margin))
    x1 = min(image_shape[1], int(np.ceil(ox+(columns-1)*sx+margin)))
    y1 = min(image_shape[0], int(np.ceil(oy+(rows-1)*sy+margin)))
    return [x0, y0, x1-x0, y1-y0]
