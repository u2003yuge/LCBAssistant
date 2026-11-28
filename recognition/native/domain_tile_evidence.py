"""Directional artwork evidence on squares BETWEEN nodes, never node labels.

Returns hypotheses, not confirmed gameplay areas. Both distance conventions
are compared explicitly; partial/blank observations remain ambiguous.
"""
from functools import lru_cache

import cv2
import numpy as np

try:
    from .node_attributes import artwork
except ImportError:
    from node_attributes import artwork

# Bits: top-left, top-right, bottom-left, bottom-right; from asset documentation.
TILE_BITS = {1: 4, 2: 8, 3: 12, 4: 2, 5: 6, 6: 10, 7: 14,
             8: 1, 9: 5, 10: 9, 11: 13, 12: 3, 13: 7, 14: 11}


def feature(gray):
    smooth = cv2.GaussianBlur(gray.astype(np.float32), (0, 0), 1.)
    return np.stack((cv2.Sobel(smooth, cv2.CV_32F, 1, 0),
                     cv2.Sobel(smooth, cv2.CV_32F, 0, 1)), axis=-1)


@lru_cache(maxsize=4)
def kernels(size):
    yy, xx = np.mgrid[:size, :size]
    # Remove node/text neighbourhoods at the four corners of each tile.
    mask = np.ones((size, size), np.float32)
    for cx, cy in ((0, 0), (size, 0), (0, size), (size, size)):
        mask[(xx-cx)**2+(yy-cy)**2 < (size*.28)**2] = 0
    mask[(yy < size*.24) & ((xx < size*.42) | (xx > size*.58))] = 0
    features = []
    for index in TILE_BITS:
        rgba = artwork(f'area_tiles_128/area_tile_{index}.png')
        if rgba is None:
            raise FileNotFoundError(f'area_tile_{index}.png')
        alpha = cv2.resize(rgba[:, :, 3], (size, size), interpolation=cv2.INTER_AREA)
        vector = (feature(alpha)*mask[..., None]).ravel()
        features.append(vector/max(float(np.linalg.norm(vector)), 1e-8))
    return np.asarray(features), mask


def extract_tiles(image, centers, pitch, size=40):
    if not np.isfinite(pitch) or pitch <= 0:
        raise ValueError('pitch must be positive and finite')
    if not centers:
        return {'cells': [], 'candidates': [], 'status': 'ambiguous'}
    ids = list(centers)
    slots = np.array([list(map(int, ident.removeprefix('node:r').split('c')))[::-1] for ident in ids])
    origin = np.median(np.asarray(list(centers.values()))-(slots-1)*pitch, axis=0)
    templates, mask = kernels(size)
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    cells, scores, cell_slots = [], [], []
    offsets = np.array([[0, 0], [1, 0], [0, 1], [1, 1]])
    coords = np.arange(size, dtype=np.float32)*pitch/size
    for row in range(int(slots[:, 1].min())-1, int(slots[:, 1].max())+1):
        for col in range(int(slots[:, 0].min())-1, int(slots[:, 0].max())+1):
            x, y = origin+(np.array([col, row])-1)*pitch
            if x < 0 or y < 0 or x+pitch >= gray.shape[1] or y+pitch >= gray.shape[0]:
                continue
            patch = cv2.remap(gray, np.broadcast_to(coords+x, (size, size)).copy(),
                              np.broadcast_to((coords+y)[:, None], (size, size)).copy(), cv2.INTER_LINEAR)
            vector = (feature(patch)*mask[..., None]).ravel()
            energy = float(np.linalg.norm(vector))
            similarity = templates @ (vector/max(energy, 1e-8))
            scores.append(similarity)
            cell_slots.append(np.array([col, row])+offsets)
            index = int(np.argmax(similarity))
            cells.append({'box': [float(x), float(y), float(pitch), float(pitch)],
                          'tile': list(TILE_BITS)[index], 'score': float(similarity[index]),
                          'gradientEnergy': energy, 'scores': similarity.tolist()})
    candidates = []
    if scores:
        scores, cell_slots = np.asarray(scores), np.asarray(cell_slots)
        for ident, slot in zip(ids, slots):
            for metric in ('manhattan', 'euclidean'):
                distances = np.abs(cell_slots-slot)
                distances = distances.sum(axis=-1) if metric == 'manhattan' else np.sqrt((distances**2).sum(axis=-1))
                for radius in (2, 3):
                    bits = ((distances <= radius)*np.array([1, 2, 4, 8])).sum(axis=-1)
                    values = [scores[i, list(TILE_BITS.values()).index(int(bit))]
                              for i, bit in enumerate(bits) if bit in TILE_BITS.values()]
                    candidates.append({'nodeId': ident, 'metric': metric, 'radius': radius,
                                       'visibleCells': len(values),
                                       'score': float(np.mean(values)) if len(values) >= 4 else -1.})
    candidates.sort(key=lambda x: x['score'], reverse=True)
    best = candidates[0] if candidates and candidates[0]['score'] > 0 else None
    affected = []
    if best:
        delta = np.abs(slots-slots[ids.index(best['nodeId'])])
        distance = delta.sum(axis=1) if best['metric'] == 'manhattan' else np.sqrt((delta**2).sum(axis=1))
        affected = [ident for ident, included in zip(ids, distance <= best['radius']) if included]
    return {'cells': cells, 'candidates': candidates, 'status': 'ambiguous',
            'affectedNodeHypothesis': affected,
            'evidence': 'signed Sobel correlation with alpha tile artwork, square-cell coordinates; uncalibrated'}
