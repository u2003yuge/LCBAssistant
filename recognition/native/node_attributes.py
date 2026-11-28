"""Independent pixel evidence for BOSS identity and the realtopia source.

Only shipped artwork is cached. No reference screenshots or answers are read.
"""
from functools import lru_cache
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path

import cv2
import numpy as np


BOSSES = {
    'shdbjg': 'icon_battle_mid_boss_shdbjg.png',
    'shsgzd': 'icon_battle_mid_boss_shsgzd.png',
    'shwksc': 'icon_battle_mid_boss_shwksc$0.png',
    'cadejo': 'icon_battle_boss_cadejo$0.png',
    'shchmr': 'icon_battle_boss_shchmr$0.png',
    'shorbb': 'icon_battle_boss_shorbb$0.png',
}


def asset_root():
    model = os.environ.get('LCB_PADDLEOCR_REC')
    return (Path(model).parents[4] if model else Path(__file__).resolve().parents[2]/'assets')


@lru_cache(maxsize=32)
def artwork(relative):
    path = asset_root()/relative
    if not path.exists():
        return None
    return cv2.imdecode(np.fromfile(path, dtype=np.uint8), cv2.IMREAD_UNCHANGED)


def masked_zncc(image, template, mask):
    """Weighted zero-mean NCC, excluding transparent RGB from all statistics."""
    return match_prepared(image, prepare_zncc(template, mask))


def prepare_zncc(template, mask):
    template, mask = template.astype(np.float32), mask.astype(np.float32)
    weight = float(mask.sum())
    if weight < 12:
        return None
    centered = template-float(np.sum(template*mask)/weight)
    kernel = centered*mask
    energy = float(np.sum(centered*centered*mask))
    return mask, weight, kernel, energy


def match_prepared(image, prepared):
    if prepared is None:
        return None
    mask, weight, kernel, energy = prepared
    if image.shape[0] < mask.shape[0] or image.shape[1] < mask.shape[1]:
        return None
    image = image.astype(np.float32)
    numerator = cv2.matchTemplate(image, kernel, cv2.TM_CCORR)
    sums = cv2.matchTemplate(image, mask, cv2.TM_CCORR)
    squares = cv2.matchTemplate(image*image, mask, cv2.TM_CCORR)
    variance = np.maximum(0, squares-sums*sums/weight)
    denominator = np.sqrt(variance*energy)
    scores = np.divide(numerator, denominator, out=np.full_like(numerator, -1), where=denominator > 1e-5)
    return np.clip(scores, -1, 1)


def prepare_scaled_artwork(rgba, size, annular, inner=.22):
    scaled = cv2.resize(rgba, (size, size), interpolation=cv2.INTER_AREA)
    alpha = scaled[:, :, 3].astype(np.float32)/255.
    alpha[alpha < (.06 if annular else .55)] = 0
    yy, xx = np.ogrid[:size, :size]
    squared = (xx-size/2)**2+(yy-size/2)**2
    template_gray = cv2.cvtColor(scaled[:, :, :3], cv2.COLOR_BGR2GRAY)
    if annular:
        template_gray = scaled[:, :, 3]
        alpha = np.ones_like(alpha)
    alpha[squared > (size*(.49 if annular else .42))**2] = 0
    if annular:
        alpha[squared < (size*inner)**2] = 0
    return prepare_zncc(template_gray, alpha)


@lru_cache(maxsize=128)
def cached_scaled_artwork(relative, size, annular, inner=.22):
    """Cache only immutable shipped-template terms, never scene pixels/results."""
    rgba = artwork(relative)
    return prepare_scaled_artwork(rgba, size, annular, inner) if rgba is not None else None


def match_artwork(gray, rgba, extent, center, factors, annular=False, inner=.22):
    if rgba is None:
        return {'score': -1.}
    best = {'score': -1.}
    cx, cy = center
    for factor in factors:
        size = max(12, round(extent*factor))
        if isinstance(rgba, str):
            if os.environ.get('LCB_ATTRIBUTE_TEMPLATE_CACHE', '1') == '0':
                source = artwork(rgba)
                prepared = prepare_scaled_artwork(source, size, annular, inner) if source is not None else None
            else:
                prepared = cached_scaled_artwork(rgba, size, annular, inner)
        else:
            prepared = prepare_scaled_artwork(rgba, size, annular, inner)
        pad = max(3, round(extent*.10))
        x0, y0 = round(cx-size/2)-pad, round(cy-size/2)-pad
        x1, y1 = x0+size+2*pad, y0+size+2*pad
        if x0 < 0 or y0 < 0 or x1 > gray.shape[1] or y1 > gray.shape[0]:
            continue
        scores = match_prepared(gray[y0:y1, x0:x1], prepared)
        if scores is None:
            continue
        _, score, _, loc = cv2.minMaxLoc(scores)
        if score > best['score']:
            best = {'score': float(score), 'box': [x0+loc[0], y0+loc[1], size, size], 'scale': factor}
    return best


def recognize_bosses(image, results, centers, pitch):
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    predictions = []
    for item in results:
        if item.get('text') != '险路恶敌' or item.get('id') not in centers:
            continue
        ranking = []
        for ident, filename in BOSSES.items():
            evidence = match_artwork(gray, 'nodes/node_color/'+filename, pitch,
                                     centers[item['id']], (.65, .8, .95, 1.1, 1.25, 1.4))
            ranking.append({'id': ident, **evidence})
        ranking.sort(key=lambda x: x['score'], reverse=True)
        margin = ranking[0]['score']-ranking[1]['score']
        accepted = ranking[0]['score'] >= .45 and margin >= .035
        prediction = {'nodeId': item['id'], 'bossId': ranking[0]['id'] if accepted else 'unknown',
                      'status': 'confirmed' if accepted else 'ambiguous',
                      'margin': margin, 'candidates': ranking,
                      'algorithm': 'alpha-aware masked ZNCC, six shipped BOSS sprites'}
        item['boss'] = prediction
        predictions.append(prediction)
    return predictions


def recognize_core(image, centers, pitch):
    mode = os.environ.get('LCB_CORE_MATCHER', 'atlas')
    if mode not in ('reference', 'atlas'):
        raise ValueError('LCB_CORE_MATCHER must be reference or atlas')
    if mode == 'atlas' and os.environ.get('LCB_CORE_RING_REVIEW', 'off') == 'off':
        if artwork('area_tiles_128/weather_eye_main.png') is None:
            return None
        try:
            from .core_scale_evidence import rank_core
        except ImportError:
            from core_scale_evidence import rank_core
        result = rank_core(image, centers, pitch, 0,
                           workers=max(1, min(4, int(os.environ.get('LCB_ATTRIBUTE_WORKERS', '4')))),
                           atlas=True, coherent=False)
        if result:
            result['candidates'] = result['candidates'][:3]
            result['evidence'] = 'weather_eye_main alpha shape, annular highpass/edge ZNCC consensus; shared score atlas'
    else:
        result = recognize_core_reference(image, centers, pitch)
    if result and not result.get('nodeId') and os.environ.get('LCB_CORE_SCALE_REVIEW', 'off') == 'canonical80':
        try:
            from .core_scale_evidence import rank_core
        except ImportError:
            from core_scale_evidence import rank_core
        review = rank_core(image, centers, pitch, 80)
        result['scaleReview'] = review
        if review and review.get('nodeId'):
            result['primaryEvidence'] = {key: result[key] for key in ('score', 'margin', 'candidates')}
            result.update(nodeId=review['nodeId'], status='confirmed', score=review['score'],
                          margin=review['margin'], candidates=review['candidates'][:3],
                          evidence=result['evidence']+'; experimental canonical80 fallback')
    boundary_mode = os.environ.get('LCB_CORE_BOUNDARY_REVIEW', 'off')
    if result and not result.get('nodeId') and boundary_mode in ('consensus', 'multiscale'):
        try:
            from .domain_tile_consensus import analyze, review_core
        except ImportError:
            from domain_tile_consensus import analyze, review_core
        primary = analyze(image, centers, pitch, compact=True)
        verification = analyze(image, centers, pitch, compact=True, size=56) if boundary_mode == 'multiscale' else None
        result = review_core(result, primary, verification)
    return result


def recognize_core_reference(image, centers, pitch):
    rgba = 'area_tiles_128/weather_eye_main.png'
    if artwork(rgba) is None:
        return None
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    highpass = gray.astype(np.float32)-cv2.GaussianBlur(gray, (0,0), max(2.,pitch*.05))
    edges = cv2.Canny(gray,40,120)
    def score_node(pair, inner=.22):
        node_id, center = pair
        match = match_artwork(highpass, rgba, pitch, center, (1.1,1.3,1.5,1.7), annular=True, inner=inner)
        edge_match = match_artwork(edges, rgba, pitch, center, (1.1,1.3,1.5,1.7), annular=True, inner=inner)
        return {'nodeId': node_id, **match, 'highpassScore':match['score'],
                'edgeScore':edge_match['score'], 'score':.5*(match['score']+edge_match['score'])}
    workers = max(1,min(4,int(os.environ.get('LCB_ATTRIBUTE_WORKERS','4'))))
    if workers == 1:
        ranking = list(map(score_node,centers.items()))
    else:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            ranking = list(pool.map(score_node,centers.items()))
    ranking.sort(key=lambda x: x['score'], reverse=True)
    if not ranking:
        return None
    margin = ranking[0]['score']-(ranking[1]['score'] if len(ranking)>1 else 0)
    accepted = ranking[0]['score'] >= .18 and margin >= .035
    result = {'type': 'realtopia-core', 'name': '实托邦核心',
            'nodeId': ranking[0]['nodeId'] if accepted else None,
            'status': 'confirmed' if accepted else 'ambiguous',
            'score': ranking[0]['score'], 'margin': margin, 'candidates': ranking[:3],
            'evidence': 'weather_eye_main alpha shape, annular highpass/edge ZNCC consensus'}
    if not accepted and os.environ.get('LCB_CORE_RING_REVIEW', 'off') == 'consensus':
        # Compare every visible node; top-three-only rescoring could invent a
        # margin by omitting a competing node. Never replace a confirmed source.
        with ThreadPoolExecutor(max_workers=workers) as pool:
            review = list(pool.map(lambda pair: score_node(pair, .28), centers.items()))
        review.sort(key=lambda item: item['score'], reverse=True)
        review_margin = review[0]['score']-(review[1]['score'] if len(review)>1 else 0)
        consensus = review[0]['nodeId'] == ranking[0]['nodeId']
        recovered = consensus and review[0]['score'] >= .18 and review_margin >= .035
        result['ringReview'] = {'inner': .28, 'margin': review_margin, 'score': review[0]['score'],
                                'consensus': consensus, 'accepted': recovered, 'candidates': review[:3]}
        if recovered:
            result['primaryEvidence'] = {key: result[key] for key in ('score','margin','candidates')}
            result.update(nodeId=review[0]['nodeId'], status='confirmed', score=review[0]['score'],
                          margin=review_margin, candidates=review[:3],
                          evidence=result['evidence']+'; confirmed by independent outer-annulus ranking')
    return result
