"""Pixel-only, scale-canonical coherent core matching; opt-in until evaluated."""
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache

import cv2
import numpy as np

try:
    from .node_attributes import cached_scaled_artwork, match_prepared
except ImportError:  # Direct sidecar/PyInstaller entry point.
    from node_attributes import cached_scaled_artwork, match_prepared


@lru_cache(maxsize=4)
def executor(workers):
    return ThreadPoolExecutor(max_workers=workers, thread_name_prefix='core-scale')


def rank_core(image, centers, pitch, canonical_pitch=64, inner=.22, workers=4, atlas=False, coherent=True):
    if not np.isfinite(pitch) or pitch <= 0:
        raise ValueError('pitch must be positive and finite')
    factor = min(1., canonical_pitch/pitch) if canonical_pitch else 1.
    # One exact affine scale keeps image pixels, template extents and returned
    # boxes in the same coordinate system, including non-integer frame sizes.
    if factor != 1:
        image = cv2.warpAffine(image, np.array([[factor, 0, 0], [0, factor, 0]]),
                               (int(np.ceil(image.shape[1]*factor)), int(np.ceil(image.shape[0]*factor))),
                               flags=cv2.INTER_LINEAR)
    extent = pitch*factor
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    highpass = gray.astype(np.float32)-cv2.GaussianBlur(gray, (0, 0), max(2., extent*.05))
    edges = cv2.Canny(gray, 40, 120).astype(np.float32)
    variants = [(scale, max(12, round(extent*scale))) for scale in (1.1, 1.3, 1.5, 1.7)]
    prepared = [(scale, size, cached_scaled_artwork('area_tiles_128/weather_eye_main.png', size, True, inner))
                for scale, size in variants]
    pad = max(3, round(extent*.10))
    maps = {}
    if atlas and centers:
        positions = np.asarray(list(centers.values()))*factor
        extra = max(v[1] for v in variants)/2+pad+2
        low = np.maximum(0, np.floor(positions.min(axis=0)-extra)).astype(int)
        high = np.minimum(gray.shape[::-1], np.ceil(positions.max(axis=0)+extra)).astype(int)
        def build(item):
            scale, size, template = item
            planes = [match_prepared(plane[low[1]:high[1], low[0]:high[0]], template)
                      for plane in (highpass, edges)]
            return size, planes
        maps = dict(map(build, prepared) if workers == 1 else executor(workers).map(build, prepared))

    def score_node(pair):
        ident, center = pair
        cx, cy = np.asarray(center)*factor
        best = {'nodeId': ident, 'score': -1.}
        separate_high, separate_edge = -1., -1.
        for scale, size, template in prepared:
            x0, y0 = round(cx-size/2)-pad, round(cy-size/2)-pad
            x1, y1 = x0+size+2*pad, y0+size+2*pad
            if min(x0, y0) < 0 or x1 > gray.shape[1] or y1 > gray.shape[0]:
                continue
            if atlas:
                a, b = maps[size]
                high = a[y0-low[1]:y0-low[1]+2*pad+1, x0-low[0]:x0-low[0]+2*pad+1] if a is not None else None
                edge = b[y0-low[1]:y0-low[1]+2*pad+1, x0-low[0]:x0-low[0]+2*pad+1] if b is not None else None
            else:
                high = match_prepared(highpass[y0:y1, x0:x1], template)
                edge = match_prepared(edges[y0:y1, x0:x1], template)
            if high is None or edge is None:
                continue
            if not coherent:
                _, high_score, _, (dx, dy) = cv2.minMaxLoc(high)
                edge_score = cv2.minMaxLoc(edge)[1]
                if high_score > separate_high:
                    separate_high = high_score
                    best.update(box=[(x0+dx)/factor, (y0+dy)/factor, size/factor, size/factor], scale=scale)
                separate_edge = max(separate_edge, edge_score)
                best.update(score=.5*(separate_high+separate_edge), highpassScore=separate_high, edgeScore=separate_edge)
                continue
            # Combine score maps BEFORE maximization. Independent maxima may
            # come from different objects, offsets or scales.
            _, score, _, (dx, dy) = cv2.minMaxLoc((high+edge)*.5)
            if score > best['score']:
                best.update(score=float(score), highpassScore=float(high[dy, dx]),
                            edgeScore=float(edge[dy, dx]), scale=scale,
                            box=[(x0+dx)/factor, (y0+dy)/factor, size/factor, size/factor])
        return best

    ranking = list(map(score_node, centers.items()) if workers == 1 else executor(workers).map(score_node, centers.items()))
    ranking.sort(key=lambda x: x['score'], reverse=True)
    if not ranking:
        return None
    margin = ranking[0]['score']-(ranking[1]['score'] if len(ranking) > 1 else 0)
    accepted = ranking[0]['score'] >= .18 and margin >= .035
    return {'type': 'realtopia-core', 'name': '\u5b9e\u6258\u90a6\u6838\u5fc3',
            'nodeId': ranking[0]['nodeId'] if accepted else None,
            'status': 'confirmed' if accepted else 'ambiguous', 'score': ranking[0]['score'],
            'margin': margin, 'candidates': ranking, 'coordinateSpace': 'normalized-frame',
            'scaleFactor': factor, 'evidence': ('coherent' if coherent else 'independent')+' annular highpass/edge masked ZNCC'}
