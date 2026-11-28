"""Pixel-only controlled annulus and co-location ablation; not production."""
from functools import lru_cache
from concurrent.futures import ThreadPoolExecutor
import time

import cv2
import numpy as np

from .node_attributes import artwork, prepare_zncc, match_prepared


@lru_cache(maxsize=256)
def kernel(size, inner):
    sprite = cv2.resize(artwork('area_tiles_128/weather_eye_main.png'),
                        (size, size), interpolation=cv2.INTER_AREA)
    yy, xx = np.ogrid[:size, :size]
    squared = (xx-size/2)**2+(yy-size/2)**2
    mask = ((squared >= (size*inner)**2) & (squared <= (size*.49)**2)).astype(np.float32)
    return prepare_zncc(sprite[:, :, 3], mask)


def scan(image, centers, pitch):
    started = time.perf_counter()
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    hp = gray.astype(np.float32)-cv2.GaussianBlur(gray, (0, 0), max(2., pitch*.05))
    edges = cv2.Canny(gray, 40, 120)

    def score_node(pair):
        ident, (cx, cy) = pair
        candidates = {}
        for inner in (.22, .28, .34, .38):
            hp_best, edge_best, fused_best = -1., -1., -1.
            hp_box, fused_box = None, None
            for factor in (1.1, 1.3, 1.5, 1.7):
                size = max(12, round(pitch*factor))
                pad = max(3, round(pitch*.10))
                x0, y0 = round(cx-size/2)-pad, round(cy-size/2)-pad
                x1, y1 = x0+size+2*pad, y0+size+2*pad
                if x0 < 0 or y0 < 0 or x1 > gray.shape[1] or y1 > gray.shape[0]:
                    continue
                prepared = kernel(size, inner)
                a = match_prepared(hp[y0:y1, x0:x1], prepared)
                b = match_prepared(edges[y0:y1, x0:x1], prepared)
                _, score, _, loc = cv2.minMaxLoc(a)
                if score > hp_best:
                    hp_best, hp_box = score, [x0+loc[0], y0+loc[1], size, size]
                edge_best = max(edge_best, float(b.max()))
                _, score, _, loc = cv2.minMaxLoc(.5*(a+b))
                if score > fused_best:
                    fused_best, fused_box = score, [x0+loc[0], y0+loc[1], size, size]
            candidates[f'{inner:.2f}-independent'] = {'nodeId': ident, 'score': .5*(hp_best+edge_best), 'box': hp_box}
            candidates[f'{inner:.2f}-colocated'] = {'nodeId': ident, 'score': fused_best, 'box': fused_box}
        return candidates

    with ThreadPoolExecutor(max_workers=4) as pool:
        nodes = list(pool.map(score_node, centers.items()))
    output = {}
    for name in nodes[0] if nodes else []:
        ranking = sorted((item[name] for item in nodes), key=lambda item: item['score'], reverse=True)
        margin = ranking[0]['score']-ranking[1]['score'] if len(ranking) > 1 else 0.
        accepted = ranking[0]['score'] >= .18 and margin >= .035
        output[name] = {'nodeId': ranking[0]['nodeId'] if accepted else None,
                        'score': ranking[0]['score'], 'margin': margin, 'candidates': ranking[:3],
                        'status': 'confirmed' if accepted else 'ambiguous'}
    return output, (time.perf_counter()-started)*1000
