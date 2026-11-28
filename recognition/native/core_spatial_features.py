"""Pixel-only experimental node features; no training data or state lookup."""
import cv2
import numpy as np
from .frame_geometry import content_bounds


def hud_features(image):
    x, y, w, h = content_bounds(image)
    crop = image[y:y+round(.12*h), x+round(.40*w):x+round(.48*w)]
    gray = cv2.cvtColor(cv2.resize(crop, (24, 24)), cv2.COLOR_BGR2GRAY).astype(np.float32)/255
    return ((gray-gray.mean())/max(float(gray.std()), .03)).ravel()


def extract(image, centers, pitch, include_luminance=False):
    if not np.isfinite(pitch) or pitch <= 0:
        raise ValueError('A fitted positive pitch is required')
    ids, features, boxes = [], [], []
    axis = (np.arange(64, dtype=np.float32)+.5)/64-.5
    for ident, (cx, cy) in centers.items():
        extent = 1.5*pitch
        x0, y0, x1, y1 = cx-extent/2, cy-extent/2, cx+extent/2, cy+extent/2
        # A partial crop cannot be synthesized from reflected background.
        if x0 < 0 or y0 < 0 or x1 >= image.shape[1] or y1 >= image.shape[0]:
            continue
        mx, my = np.meshgrid(cx+axis*extent, cy+axis*extent)
        patch = cv2.remap(image, mx, my, cv2.INTER_LINEAR)
        gray = cv2.cvtColor(patch, cv2.COLOR_BGR2GRAY).astype(np.float32)/255
        hp = gray-cv2.GaussianBlur(gray, (0, 0), 2.5)
        contrast = max(float(gray.std()), .03)
        normalized = (gray-gray.mean())/contrast
        gradient = cv2.magnitude(cv2.Sobel(gray, cv2.CV_32F, 1, 0),
                                 cv2.Sobel(gray, cv2.CV_32F, 0, 1))/contrast
        lab = cv2.cvtColor(patch.astype(np.float32)/255, cv2.COLOR_BGR2Lab)
        saturation = cv2.cvtColor(patch, cv2.COLOR_BGR2HSV)[:, :, 1].astype(np.float32)/255
        blocks = [cv2.resize(x, (8, 8), interpolation=cv2.INTER_AREA).ravel()
                  for x in (normalized, hp/contrast, gradient)]
        blocks += [cv2.resize(x, (4, 4), interpolation=cv2.INTER_AREA).ravel()
                   for x in (lab[:, :, 1]/128, lab[:, :, 2]/128, saturation)]
        spectrum = np.log1p(np.abs(cv2.dct(normalized)[:8, :8]))
        spectrum[0, 0] = 0
        blocks.append(spectrum.ravel())
        if include_luminance:
            blocks.append(cv2.resize(gray, (8, 8), interpolation=cv2.INTER_AREA).ravel())
        features.append(np.concatenate(blocks))
        ids.append(ident)
        boxes.append([x0, y0, x1-x0, y1-y0])
    raw = np.asarray(features, dtype=np.float32).reshape(-1, 368 if include_luminance else 304)
    return {'ids': ids, 'features': raw, 'boxes': boxes}


def standardized(values):
    values = np.asarray(values, dtype=np.float64)
    return (values-values.mean())/max(float(values.std()), 1e-6)


def domain_candidates(ids, node_scores, metric, objective='contrast'):
    """Score radius 2/3 hypotheses without gold radius or gold domain inputs."""
    slots = []
    for ident in ids:
        row, col = ident.removeprefix('node:r').split('c')
        slots.append((int(col), int(row)))
    slots = np.asarray(slots, dtype=float)
    delta = slots[:, None, :]-slots[None, :, :]
    distance = (np.abs(delta).sum(axis=2) if metric == 'manhattan'
                else np.sqrt(np.square(delta).sum(axis=2)))
    best = np.full(len(ids), -1e6)
    radii = np.zeros(len(ids), dtype=int)
    for radius in (2, 3):
        inside = distance <= radius
        count = inside.sum(axis=1)
        outside = len(ids)-count
        if objective == 'squared-error':
            expected = inside.astype(float)*2-1
            score = -np.mean((expected-node_scores[None, :])**2, axis=1)
        else:
            score = (inside @ node_scores/np.maximum(count, 1)
                     - (~inside) @ node_scores/np.maximum(outside, 1))
        score[(count < 2) | (outside < 2)] = -1e6
        better = score > best
        best[better], radii[better] = score[better], radius
    return best, radii
