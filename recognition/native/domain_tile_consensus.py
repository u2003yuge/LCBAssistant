"""Pixel-only boundary alternatives with explicit global contradiction scores.

Caches contain shipped-artwork kernels only. Scores remain uncalibrated until
independent evidence confirms them; no screenshot identifiers enter this API.
"""
from functools import lru_cache

import cv2
import numpy as np

try:
    from .domain_tile_evidence import TILE_BITS, kernels, feature
    from .node_attributes import artwork
except ImportError:
    from domain_tile_evidence import TILE_BITS, kernels, feature
    from node_attributes import artwork


def planes(gray, selected=None):
    gray = gray.astype(np.float32)
    gradient = feature(gray)
    magnitude = np.linalg.norm(gradient, axis=-1)
    orientation = gradient / np.maximum(magnitude[..., None], 4.)
    if selected == ('signed', 'orientation'):
        return {'signed': gradient, 'orientation': orientation}
    highpass = gray-cv2.GaussianBlur(gray, (0, 0), 3.)
    return {'signed': gradient, 'orientation': orientation,
            'highpass': highpass[..., None], 'magnitude': magnitude[..., None]}


@lru_cache(maxsize=4)
def bank(size):
    _, mask = kernels(size)
    vectors = {}
    for index in TILE_BITS:
        alpha = cv2.resize(artwork(f'area_tiles_128/area_tile_{index}.png')[:, :, 3], (size, size), interpolation=cv2.INTER_AREA)
        for name, plane in planes(alpha).items():
            value = (plane*mask[..., None]).ravel()
            vectors.setdefault(name, []).append(value/max(float(np.linalg.norm(value)), 1e-8))
    return {key: np.ascontiguousarray(value, dtype=np.float32) for key, value in vectors.items()}, mask


def tile_features(image, centers, pitch, size=40, selected=None):
    if not np.isfinite(pitch) or pitch <= 0:
        raise ValueError('pitch must be positive and finite')
    if not centers:
        return [], {}, []
    ids = list(centers)
    slots = np.array([list(map(int, ident.removeprefix('node:r').split('c')))[::-1] for ident in ids])
    origin = np.median(np.asarray(list(centers.values()))-(slots-1)*pitch, axis=0)
    templates, mask = bank(size)
    if selected:
        templates = {key: templates[key] for key in selected}
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    coords = np.arange(size, dtype=np.float32)*pitch/size
    xx, yy = np.meshgrid(coords, coords)
    cells, vectors = [], {name: [] for name in templates}
    for row in range(int(slots[:, 1].min())-1, int(slots[:, 1].max())+1):
        for col in range(int(slots[:, 0].min())-1, int(slots[:, 0].max())+1):
            x, y = origin+(np.array([col, row])-1)*pitch
            if x < 0 or y < 0 or x+pitch >= gray.shape[1] or y+pitch >= gray.shape[0]:
                continue
            patch = cv2.remap(gray, xx+np.float32(x), yy+np.float32(y), cv2.INTER_LINEAR)
            for name, plane in planes(patch, selected).items():
                if name not in vectors:
                    continue
                value = (plane*mask[..., None]).ravel()
                vectors[name].append(value/max(float(np.linalg.norm(value)), 1e-8))
            cells.append({'slot': [col, row], 'box': [float(x), float(y), float(pitch), float(pitch)]})
    scores = {name: cv2.gemm(np.ascontiguousarray(value, dtype=np.float32), templates[name].T, 1., None, 0.)
              for name, value in vectors.items()} if cells else {}
    return cells, scores, slots


def candidate_geometry(ids, slots, cells, center_ids=None, metrics=('manhattan', 'euclidean'), radii=(2, 3)):
    if not cells:
        return [], np.empty((0, 0), np.int32)
    corners = np.asarray([cell['slot'] for cell in cells])[:, None, :]+np.array([[0, 0], [1, 0], [0, 1], [1, 1]])
    candidates, indices = [], []
    lookup = np.full(16, -1, dtype=np.int32)
    for index, bits in enumerate(TILE_BITS.values()):
        lookup[bits] = index
    allowed_centers = set(center_ids) if center_ids is not None else None
    for ident, slot in zip(ids, slots):
        if allowed_centers is not None and ident not in allowed_centers:
            continue
        for metric in metrics:
            delta = np.abs(corners-slot)
            distances = delta.sum(axis=-1) if metric == 'manhattan' else np.sqrt((delta**2).sum(axis=-1))
            for radius in radii:
                bits = ((distances <= radius)*np.array([1, 2, 4, 8])).sum(axis=-1)
                indices.append(lookup[bits])
                candidates.append({'nodeId': ident, 'metric': metric, 'radius': radius,
                                   'visibleCells': int(np.count_nonzero(lookup[bits] >= 0))})
    return candidates, np.asarray(indices)


def rank_scores(candidates, indices, scores, objective):
    valid = indices >= 0
    counts = valid.sum(axis=1)
    expected = scores[np.arange(scores.shape[0])[None, :], np.maximum(indices, 0)]
    strongest = np.maximum(scores.max(axis=1), 0)
    if objective == 'mean':
        values = (expected*valid).sum(axis=1)/np.maximum(counts, 1)
    elif objective == 'support':
        values = (expected*valid).sum(axis=1)/np.sqrt(np.maximum(counts, 1))
    elif objective == 'contrast':
        values = ((expected*valid).sum(axis=1)/np.maximum(counts, 1)
                  -(strongest*(~valid)).sum(axis=1)/np.maximum((~valid).sum(axis=1), 1))
    elif objective == 'agreement':
        # Compare with all competing orientations in the SAME cell. Strong
        # unrelated roads or outside boundaries are not free positive evidence.
        residual = np.maximum(strongest[None, :]-np.maximum(expected, 0), 0)
        values = ((expected-residual)*valid).sum(axis=1)/np.maximum(counts, 1)
    else:
        raise ValueError('unknown boundary objective')
    values[counts < 4] = -1.
    ranked = sorted(({**item, 'score': float(score)} for item, score in zip(candidates, values)),
                    key=lambda item: item['score'], reverse=True)
    return ranked


def identify(ranking, centers):
    # Margin is between different CORE nodes, not two radii of the same core.
    distinct = []
    for item in ranking:
        if item['nodeId'] not in {c['nodeId'] for c in distinct}:
            distinct.append(item)
    best = distinct[0] if distinct else None
    margin = best['score']-distinct[1]['score'] if len(distinct) > 1 else 0.
    affected = []
    if best and best['score'] > 0:
        row, col = map(int, best['nodeId'].removeprefix('node:r').split('c'))
        for ident in centers:
            r, c = map(int, ident.removeprefix('node:r').split('c'))
            distance = abs(r-row)+abs(c-col) if best['metric'] == 'manhattan' else np.hypot(r-row, c-col)
            if distance <= best['radius']:
                affected.append(ident)
    return {'nodeId': None, 'status': 'ambiguous', 'top1': best['nodeId'] if best and best['score'] > 0 else None,
            'margin': float(margin), 'candidates': distinct[:5], 'bestHypothesis': best,
            'affectedNodeHypothesis': affected}


def analyze(image, centers, pitch, compact=False, size=40, empty_node_ids=None, difficulty=None):
    cells, scores, slots = tile_features(image, centers, pitch, size=size,
                                       selected=('signed', 'orientation') if compact else None)
    candidates, indices = candidate_geometry(list(centers), slots, cells)
    variants = {}
    if scores:
        if not compact:
            scores['joint'] = .5*(scores['signed']+scores['highpass'])
        for feature_name, values in scores.items():
            for objective in (('mean',) if compact else ('mean', 'support', 'contrast', 'agreement')):
                variants[feature_name+'-'+objective] = identify(rank_scores(candidates, indices, values, objective), centers)
        # 希望的沃土 has no visible core: its latent centre must be an empty
        # node, its distance is Manhattan, and difficulty fixes the radius.
        # Keep this as a separately named hypothesis so ordinary realtopia
        # evidence and callers that lack a reliable badge reading are intact.
        if empty_node_ids and isinstance(difficulty, int) and 0 <= difficulty <= 99:
            radius = 2 if difficulty < 12 else 3
            prior_candidates, prior_indices = candidate_geometry(
                list(centers), slots, cells, center_ids=empty_node_ids,
                metrics=('manhattan',), radii=(radius,))
            for feature_name, values in scores.items():
                variants['hope-prior-'+feature_name+'-mean'] = identify(
                    rank_scores(prior_candidates, prior_indices, values, 'mean'), centers)
    return {'variants': variants, 'cells': cells,
            'tileScores': {key: value.tolist() for key, value in scores.items()},
            'hopePrior': {'applied': bool(empty_node_ids and isinstance(difficulty, int) and 0 <= difficulty <= 99),
                          'difficulty': difficulty,
                          'radius': 2 if isinstance(difficulty, int) and 0 <= difficulty < 12 else
                                    3 if isinstance(difficulty, int) and 12 <= difficulty <= 99 else None,
                          'metric': 'manhattan', 'emptyNodeIds': sorted(empty_node_ids or [])},
            'status': 'ambiguous', 'evidence': 'alpha tile gradients/highpass, global competing-boundary hypotheses'}


def review_core(baseline, analysis, verification=None):
    """Conservative opt-in consensus. Retain confirmed cores without override.

    The central alpha motif and two boundary measurements must name the same
    node. This is not a calibrated probability or a solution for hope cores.
    """
    if not baseline or baseline.get('nodeId') or not baseline.get('candidates'):
        return baseline
    variants = analysis.get('variants', {})
    signed = variants.get('signed-mean', {})
    oriented = variants.get('orientation-mean', {})
    candidate = baseline['candidates'][0]
    agreed = (candidate['score'] > 0 and signed.get('top1') is not None
              and candidate['nodeId'] == signed.get('top1') == oriented.get('top1'))
    if verification is not None:
        checks = verification.get('variants', {})
        agreed = (agreed and candidate['nodeId'] == checks.get('signed-mean', {}).get('top1')
                  == checks.get('orientation-mean', {}).get('top1'))
    result = dict(baseline)
    result['boundaryReview'] = {'agreed': agreed, 'signed': signed, 'orientation': oriented,
                                'calibrated': False, 'resolutionVerification': verification}
    if agreed:
        result['primaryEvidence'] = {key: baseline.get(key) for key in ('score', 'margin', 'candidates')}
        result.update(nodeId=candidate['nodeId'], status='confirmed',
                      evidence=baseline.get('evidence', '')+'; experimental central-motif and two boundary-head consensus')
    return result
