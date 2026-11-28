"""Source-resolution, downward label-band review for enlarged/obscured icons."""
import re
import time
from collections import defaultdict

import cv2
import numpy as np

try:
    from .frame_geometry import source_crop
except ImportError:
    from frame_geometry import source_crop


EMPTY = {'空节点', '林间空地', '未知节点'}


def glyph_row_crop(crop):
    """Localize a white label row; discard tall marker strokes and coloured UI.

    Component geometry is relative to the supplied band, not the screenshot
    resolution. Return original pixels so thresholding does not erase strokes.
    """
    if crop is None or not crop.size:
        return None
    h, w = crop.shape[:2]
    if h < 6 or w < 12:
        return None
    hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)
    threshold = max(70, float(np.percentile(hsv[:, :, 2], 75)))
    mask = ((hsv[:, :, 1] < 90) & (hsv[:, :, 2] > threshold)).astype(np.uint8)
    _, _, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    boxes = []
    for x, y, bw, bh, area in stats[1:]:
        if (max(2, h*.12) <= bh <= h*.75 and 1 <= bw <= h*.8
                and area >= 3 and area/(bw*bh) >= .12):
            boxes.append((int(x), int(y), int(bw), int(bh)))
    groups = []
    for seed in boxes:
        baseline = seed[1]+seed[3]
        row = [b for b in boxes if abs(b[1]+b[3]-baseline) <= max(2,seed[3]*.3)
               and b[3] >= seed[3]*.5 and b[3] <= seed[3]*1.7]
        if len(row) < 3:
            continue
        row.sort()
        runs = [[]]
        for box in row:
            if runs[-1] and box[0]-(runs[-1][-1][0]+runs[-1][-1][2]) > h*.35:
                runs.append([])
            runs[-1].append(box)
        for run in runs:
            if len(run) < 3:
                continue
            x0, y0 = min(b[0] for b in run), min(b[1] for b in run)
            x1, y1 = max(b[0]+b[2] for b in run), max(b[1]+b[3] for b in run)
            if 1.8 <= (x1-x0)/max(1,y1-y0) <= 9:
                groups.append((sum(b[2]*b[3] for b in run), (x0,y0,x1,y1)))
    if not groups:
        return None
    _, (x0,y0,x1,y1) = max(groups)
    pad = max(1, round((y1-y0)*.12))
    bounds = [max(0,x0-pad),max(0,y0-pad),min(w,x1+pad),min(h,y1+pad)]
    return crop[bounds[1]:bounds[3],bounds[0]:bounds[2]], bounds


def review_labels(image, original, transform, results, centers, pitch, lexicon, recognize,
                  mode='broad'):
    if mode not in {'broad', 'gated', 'compact'}:
        raise ValueError('unsupported label review mode')
    started = time.perf_counter()
    targets = [item for item in results if item.get('id') in centers
               and item.get('text') in EMPTY and (item.get('textEvidence') or {}).get('hasText')]
    skipped = 0
    if mode != 'broad':
        def confirmed_empty(item):
            icon = item.get('iconEvidence') or {}
            names = icon.get('labels') or []
            return icon.get('status') == 'confirmed' and len(names) == 1 and names[0] in EMPTY
        kept = [item for item in targets if not confirmed_empty(item)]
        skipped = len(targets)-len(kept)
        targets = kept
    crops, descriptors = [], []
    for item in targets:
        cx, cy = centers[item['id']]
        for offset in (.25, .37, .49):
            roi = {'x': round(cx-.48*pitch), 'y': round(cy+offset*pitch),
                   'width': round(.96*pitch), 'height': round(.22*pitch)}
            frame = transform and transform.get('frameToSource')
            crop, bounds = source_crop(original if frame else image, roi,
                                       frame or [[1,0,0],[0,1,0]])
            if crop.size:
                crops.append(crop)
                descriptors.append((item['id'], offset, bounds, roi, 'band'))
                localized = glyph_row_crop(crop)
                if localized is not None:
                    tight, local = localized
                    tight_bounds = [bounds[0]+local[0],bounds[1]+local[1],
                                    bounds[0]+local[2],bounds[1]+local[3]]
                    if tight_bounds != bounds:
                        crops.append(tight)
                        descriptors.append((item['id'],offset,tight_bounds,roi,'glyph-row'))
    if mode == 'compact':
        # Decode compact glyph rows first. Only their own source bands may
        # corroborate them; unrelated blank bands never enter the wide batch.
        tight_indices = [i for i,d in enumerate(descriptors) if d[4] == 'glyph-row']
        tight_values = recognize([crops[i] for i in tight_indices],max_width=96) if tight_indices else []
        values = dict(zip(tight_indices,tight_values))
        candidates = {item['id']:{re.sub(r'[^\u3400-\u9fff]', '',label)
                                  for c in (item.get('iconEvidence') or {}).get('candidates', [])
                                  for label in c.get('labels', [])} for item in targets}
        promising = {(descriptors[i][0],descriptors[i][1]) for i,(raw,confidence) in values.items()
                     if confidence >= .85 and re.sub(r'[^\u3400-\u9fff]', '',raw)
                     in candidates[descriptors[i][0]]-EMPTY}
        wide_indices = [i for i,d in enumerate(descriptors) if d[4]=='band' and (d[0],d[1]) in promising]
        wide_values = recognize([crops[i] for i in wide_indices],max_width=192) if wide_indices else []
        values.update(zip(wide_indices,wide_values))
        ordered = sorted(values)
        descriptors = [descriptors[i] for i in ordered]
        decoded = [values[i] for i in ordered]
        crops = [crops[i] for i in ordered]
    else:
        decoded = recognize(crops, max_width=192) if crops else []
    observations = defaultdict(list)
    for (ident, offset, bounds, roi, view), (raw, confidence) in zip(descriptors, decoded):
        cleaned = re.sub(r'[^\u3400-\u9fff]', '', raw)
        exact = next((label for label in lexicon if re.sub(r'[^\u3400-\u9fff]', '', label)==cleaned), None)
        observations[ident].append({'raw':raw,'confidence':float(confidence),'exact':exact,
                                    'offset':offset,'sourceBounds':bounds,'roi':roi,'view':view})
    changed = 0
    for item in targets:
        probes = observations[item['id']]
        supported = {label for candidate in (item.get('iconEvidence') or {}).get('candidates', [])
                     for label in candidate.get('labels', [])}
        votes = defaultdict(list)
        for probe in probes:
            if probe['exact'] and probe['confidence'] >= .85:
                votes[probe['exact']].append(probe)
        winners = [label for label, group in votes.items()
                   if len({tuple(p['sourceBounds']) for p in group}) >= 2
                   and label in supported and label not in EMPTY]
        # Correlated crop views are a consistency check, not independent votes.
        if len(set(votes)-EMPTY) > 1:
            winners = []
        item['labelBandReview'] = {'observations':probes, 'supportedLabels':sorted(supported),
                                    'accepted':len(winners)==1}
        if len(winners)!=1:
            continue
        label = winners[0]
        best = max(votes[label],key=lambda x:x['confidence'])
        item['beforeLabelReview'] = {key:item.get(key) for key in ('text','decision','confidence','semantic')}
        item.update(text=label,rawText=best['raw'],confidence=best['confidence'],detected=True,
                    decision='source-label-band-consensus', sourceTextBounds=best['sourceBounds'],
                    semantic={'prediction':label,'accepted':True,'exact':True,'confidence':best['confidence'],
                              'evidence':'source-label-band and icon-candidate consensus'})
        changed += 1
    return {'reviewed':len(targets),'crops':len(crops),'changed':changed,
            'skippedConfirmedEmpty':skipped,'mode':mode,
            'elapsedMs':round((time.perf_counter()-started)*1000,2)}
