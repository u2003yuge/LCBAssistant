"""Experimental inter-node edge evidence, independent of source labels."""
import cv2
import numpy as np


def extract_boundary(image, centers, pitch):
    factor = 40/max(pitch, 1)
    frame = cv2.resize(image, None, fx=factor, fy=factor, interpolation=cv2.INTER_AREA)
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    blurred = cv2.GaussianBlur(gray, (0, 0), 1.3)
    edges = cv2.Canny(blurred, 20, 55)
    mask = np.zeros_like(gray)
    positions = np.asarray(list(centers.values()), dtype=float)*factor
    if not len(positions):
        return {'scores': {}, 'candidates': [], 'edges': edges*0, 'factor': factor}
    low, high = positions.min(axis=0)-20, positions.max(axis=0)+20
    cv2.rectangle(mask, tuple(np.maximum(low, 0).astype(int)),
                  tuple(np.minimum(high, np.array(gray.shape[::-1])-1).astype(int)), 255, -1)
    for cx, cy in positions:
        cv2.circle(mask, (round(cx), round(cy)), 15, 0, -1)
        cv2.rectangle(mask, (round(cx-19), round(cy+8)), (round(cx+19), round(cy+23)), 0, -1)
    visible = cv2.bitwise_and(edges, mask)
    distance = cv2.distanceTransform(255-visible, cv2.DIST_L2, 3)
    candidates = []
    for (ident, _), (cx, cy) in zip(centers.items(), positions):
        for radius in (2, 3):
            # Trace a diamond half a cell beyond the outer affected nodes.
            extent = (radius+.5)*40
            corners = np.asarray([[cx, cy-extent], [cx+extent, cy],
                                  [cx, cy+extent], [cx-extent, cy]], dtype=float)
            segments = []
            for start, end in zip(corners, np.roll(corners, -1, axis=0)):
                segments.append(start[None, :]+np.linspace(0, 1, 80)[:, None]*(end-start))
            points = np.rint(np.concatenate(segments)).astype(int)
            valid = ((points[:, 0] >= 0) & (points[:, 1] >= 0)
                     & (points[:, 0] < gray.shape[1]) & (points[:, 1] < gray.shape[0]))
            points = points[valid]
            points = points[mask[points[:, 1], points[:, 0]] > 0]
            if len(points) < 25:
                score = 0.
            else:
                score = float(np.exp(-distance[points[:, 1], points[:, 0]]/3).mean())
            candidates.append({'nodeId': ident, 'radius': radius, 'score': score,
                               'visibleSamples': len(points), 'polygon': (corners/factor).tolist()})
    best = {ident: max((x for x in candidates if x['nodeId'] == ident), key=lambda x: x['score'])
            for ident in centers}
    ranked = sorted(candidates, key=lambda c: c['score'], reverse=True)
    # A boundary hypothesis is useful only when it is tied to one global core
    # candidate.  Older diagnostics drew every node/radius hypothesis at once,
    # producing a screen full of crossing diamonds.  Keep all scores for audit,
    # but expose the single best hypothesis and the slots it would affect.
    global_best = ranked[0] if ranked and ranked[0]['score'] > 0 else None
    affected = []
    if global_best:
        core_id = global_best['nodeId']
        try:
            core_row, core_col = map(int, core_id.removeprefix('node:r').split('c'))
            radius = int(global_best['radius'])
            for ident in centers:
                row, col = map(int, ident.removeprefix('node:r').split('c'))
                if abs(row-core_row) + abs(col-core_col) <= radius:
                    affected.append(ident)
        except (ValueError, IndexError):
            affected = []
    return {'scores': {ident: value['score'] for ident, value in best.items()},
            'candidates': ranked,
            'bestCandidate': global_best,
            'affectedNodeIds': affected,
            'edges': visible, 'factor': factor,
            'evidence': 'masked inter-node Canny distance; global best diamond hypothesis, not confirmed boundary'}
