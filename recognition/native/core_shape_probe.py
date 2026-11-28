"""Experimental co-registered source-shape matching using shipped alpha artwork.

Pixel-only, independent per frame; no dataset labels or screenshot cache.
"""
from functools import lru_cache
import time

import cv2
import numpy as np

from .node_attributes import artwork, masked_zncc


def highpass(gray):
    gray = gray.astype(np.float32)
    return gray-cv2.GaussianBlur(gray, (0, 0), 2.5)


def gradient(gray):
    return cv2.magnitude(cv2.Sobel(gray, cv2.CV_32F, 1, 0),
                         cv2.Sobel(gray, cv2.CV_32F, 0, 1))


@lru_cache(maxsize=1)
def kernels():
    rgba = artwork('area_tiles_128/weather_eye_main.png')
    if rgba is None:
        return []
    prepared = []
    for factor in np.arange(.65, 1.66, .1):
        size = round(64*factor)
        sprite = cv2.resize(rgba, (size, size), interpolation=cv2.INTER_AREA)
        alpha = sprite[:, :, 3].astype(np.float32)/255
        yy, xx = np.ogrid[:size, :size]
        radius = np.hypot(xx-(size-1)/2, yy-(size-1)/2)
        mask = ((radius >= size*.20) & (radius < size*.48)).astype(np.float32)
        hp = highpass(-alpha*255)
        edge = gradient(alpha)
        prepared.append((float(factor), size, hp, edge, mask, alpha))
    return prepared


def scan(image, centers, pitch):
    started = time.perf_counter()
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    scale = 64/float(pitch)
    normalized = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_LINEAR)
    hp, edge = highpass(normalized), gradient(normalized.astype(np.float32))
    canny = cv2.Canny(normalized, 40, 120)
    rankings = {name: [] for name in ('dark', 'bright', 'gradient', 'dark-gradient', 'either-gradient',
                                     'alpha-hp', 'alpha-canny', 'alpha-consensus')}
    for node_id, (cx, cy) in centers.items():
        best = {name: {'nodeId': node_id, 'score': -1.} for name in rankings}
        for factor, size, template_hp, template_edge, mask, alpha in kernels():
            pad = 6
            x0, y0 = round(cx*scale-(size-1)/2)-pad, round(cy*scale-(size-1)/2)-pad
            x1, y1 = x0+size+2*pad, y0+size+2*pad
            if x0 < 0 or y0 < 0 or x1 > hp.shape[1] or y1 > hp.shape[0]:
                continue
            scores = masked_zncc(hp[y0:y1, x0:x1], template_hp, mask)
            gradients = masked_zncc(edge[y0:y1, x0:x1], template_edge, mask)
            alpha_hp = masked_zncc(hp[y0:y1, x0:x1], alpha, mask)
            alpha_canny = masked_zncc(canny[y0:y1, x0:x1], alpha, mask)
            if scores is None or gradients is None:
                continue
            maps = {'dark': scores, 'bright': -scores, 'gradient': gradients,
                    'dark-gradient': .7*scores+.3*gradients,
                    'either-gradient': .7*np.abs(scores)+.3*gradients,
                    'alpha-hp': alpha_hp, 'alpha-canny': alpha_canny,
                    'alpha-consensus': .5*(alpha_hp+alpha_canny)}
            for name, score_map in maps.items():
                _, score, _, loc = cv2.minMaxLoc(score_map)
                if score > best[name]['score']:
                    best[name] = {'nodeId': node_id, 'score': float(score), 'scale': factor,
                                  'box': [(x0+loc[0])/scale, (y0+loc[1])/scale, size/scale, size/scale]}
        for name in rankings:
            rankings[name].append(best[name])
    output = {}
    for name, ranking in rankings.items():
        ranking.sort(key=lambda item: item['score'], reverse=True)
        top = ranking[0] if ranking else {'score': -1., 'nodeId': None}
        margin = top['score']-ranking[1]['score'] if len(ranking) > 1 else 0.
        accepted = top['score'] >= .18 and margin >= .035
        output[name] = {'nodeId': top['nodeId'] if accepted else None, 'score': top['score'],
                        'margin': margin, 'candidates': ranking[:3],
                        'status': 'confirmed' if accepted else 'ambiguous'}
    return output, (time.perf_counter()-started)*1000
