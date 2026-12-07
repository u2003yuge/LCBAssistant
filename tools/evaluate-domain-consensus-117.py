"""Full fresh-pixel core ablation, labels read only after inference returns."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import sys
import time

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native import node_attributes
from recognition.native.domain_tile_evidence import extract_tiles
from recognition.native.domain_tile_consensus import analyze, identify, review_core
from recognition.native.frame_geometry import normalize_capture

spec = importlib.util.spec_from_file_location('evaluation', ROOT/'tools/evaluate-blackstream-reproduction.py')
evaluation = importlib.util.module_from_spec(spec)
spec.loader.exec_module(evaluation)


def timing(values):
    return {key: float(value) for key, value in zip(('mean', 'p50', 'p95'),
            (np.mean(values), np.percentile(values, 50), np.percentile(values, 95)))}


def render_domain_visual(image, capture, label, path):
    """Draw the inferred affected region without turning its latent centre into a core.

    Hope domains have no core artwork.  The centre/radius used by the geometric
    hypothesis is therefore intentionally not rendered for those records.
    """
    variants = capture['analysis']['variants']
    prediction_key = ('hope-prior-signed-mean'
                      if label.get('kind') == 'hope' and 'hope-prior-signed-mean' in variants
                      else 'orientation-mean')
    prediction = variants[prediction_key]
    affected = set(prediction.get('affectedNodeHypothesis', []))
    centers = capture['centers']
    pitch = capture['pitch']
    canvas = image.copy()
    overlay = canvas.copy()

    # Join adjacent affected grid nodes so the result reads as one region while
    # preserving the exact node-set interpretation used by the metric.
    slots = {}
    for ident in centers:
        row, col = map(int, ident.removeprefix('node:r').split('c'))
        slots[(row, col)] = ident
    for (row, col), ident in slots.items():
        if ident not in affected:
            continue
        for other_slot in ((row, col+1), (row+1, col)):
            other = slots.get(other_slot)
            if other in affected:
                a = tuple(map(round, centers[ident]))
                b = tuple(map(round, centers[other]))
                cv2.line(overlay, a, b, (35, 125, 245), round(pitch*.32), cv2.LINE_AA)
    radius = max(7, round(pitch*.25))
    for ident, (cx, cy) in centers.items():
        if ident in affected:
            cv2.circle(overlay, (round(cx), round(cy)), radius, (35, 125, 245), -1, cv2.LINE_AA)
    cv2.addWeighted(overlay, .26, canvas, .74, 0, canvas)

    for cell in capture['analysis']['cells']:
        x, y, w, h = map(round, cell['box'])
        cv2.rectangle(canvas, (x, y), (x+w, y+h), (105, 115, 125), 1)
    for ident, (cx, cy) in centers.items():
        color = (45, 165, 255) if ident in affected else (145, 145, 145)
        cv2.circle(canvas, (round(cx), round(cy)), radius, color, 2, cv2.LINE_AA)

    is_hope = label.get('kind') == 'hope'
    title = ('Hope domain: affected-area hypothesis; no core exists' if is_hope else
             'Realtopia: affected-area hypothesis')
    cv2.rectangle(canvas, (8, 7), (min(canvas.shape[1]-8, 665), 63), (20, 20, 20), -1)
    cv2.putText(canvas, title, (16, 29), cv2.FONT_HERSHEY_SIMPLEX, .56,
                (255, 255, 255), 1, cv2.LINE_AA)
    cv2.putText(canvas, 'Orange=affected nodes; gray boxes=inter-node boundary samples',
                (16, 52), cv2.FONT_HERSHEY_SIMPLEX, .48, (230, 230, 230), 1, cv2.LINE_AA)
    path.parent.mkdir(parents=True, exist_ok=True)
    cv2.imencode('.png', canvas)[1].tofile(path)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, default=ROOT.parent/'outputs/task117-boundary.json')
    parser.add_argument('--augmentation', default='none', choices=['none', 'lowres', 'dim', 'letterbox', 'occlusion'])
    parser.add_argument('--limit', type=int, default=0)
    parser.add_argument('--compact', action='store_true')
    parser.add_argument('--visual-every', type=int, default=0)
    parser.add_argument('--visual-kind', default='all', choices=['all', 'source', 'hope'])
    parser.add_argument('--visual-limit', type=int, default=0)
    parser.add_argument('--multiscale', action='store_true')
    args = parser.parse_args()
    os.environ['LCB_CORE_BOUNDARY_REVIEW'] = 'off'
    os.environ['LCB_CORE_SCALE_REVIEW'] = 'off'
    captures = []
    original = node_attributes.recognize_core

    def probe(image, centers, pitch):
        started = time.perf_counter()
        baseline = original(image, centers, pitch)
        baseline_ms = (time.perf_counter()-started)*1000
        started = time.perf_counter()
        legacy = extract_tiles(image, centers, pitch)
        legacy_ms = (time.perf_counter()-started)*1000
        captures.append({'baseline': baseline, 'analysis': None, 'legacy': identify(legacy['candidates'], centers),
                         'centers': centers, 'pitch': pitch, 'baselineMs': baseline_ms,
                         'legacyMs': legacy_ms, 'analysisMs': 0.})
        return baseline

    node_attributes.recognize_core = probe
    request = argparse.Namespace(bundle=ROOT.parent/'blackstream-map-reproduction-20260906/blackstream-map-reproduction-20260906',
                                 datasets='ideal-252', limit=args.limit, uniform=True, input_mode='source',
                                 augmentation=args.augmentation, progress=25,
                                 diagnostic_domain_consensus=True)
    try:
        report = evaluation.evaluate(request)
    finally:
        node_attributes.recognize_core = original
    assert len(captures) == len(report['records'])
    labels = evaluation.load_jsonl(request.bundle/'annotations/ideal/human-review-normalized.json')
    metrics, domains = {}, {}
    for row, capture in zip(report['records'], captures):
        label = labels[row['recordId']]
        capture['analysis'] = row.get('domainConsensusEvidence') or {'variants': {}, 'cells': [], 'tileScores': {}}
        capture['analysisMs'] = float((row.get('stages') or {}).get('domainConsensusMs', 0.))
        capture['analysis']['variants']['core-boundary-consensus'] = review_core(capture['baseline'], capture['analysis'])
        capture.update(recordId=row['recordId'], core=row['core'], captureGroup=label['captureGroup'])
        predictions = {'baseline': capture['baseline'], 'legacy': capture['legacy'], **capture['analysis']['variants']}
        for name, prediction in predictions.items():
            if not prediction:
                continue
            if name.startswith('hope-prior-') and label.get('kind') != 'hope':
                continue
            key = label['kind']+'/'+name
            # Hope domains deliberately have no core.  Their inferred latent
            # centre may organize a region hypothesis, but is not a core target.
            if label.get('kind') == 'source' and row['core']['eligible']:
                count = metrics.setdefault(key, {'cases': 0, 'correct': 0, 'wrong': 0, 'reject': 0, 'top1': 0})
                truth = label['sourceSlot']
                node = evaluation.slot_from_id(prediction.get('nodeId'))
                top = (prediction['top1'] if 'top1' in prediction else
                       prediction['candidates'][0]['nodeId'] if prediction.get('candidates') else None)
                count['cases'] += 1
                count['correct'] += node == truth
                count['wrong'] += node is not None and node != truth
                count['reject'] += node is None
                count['top1'] += evaluation.slot_from_id(top) == truth
            if label.get('domainVisibility') == 'visible' and not label.get('structureIssue') and 'affectedNodeHypothesis' in prediction:
                true = {tuple(s) for s in label.get('domainSlots', [])}
                pred = {tuple(evaluation.slot_from_id(i)) for i in prediction.get('affectedNodeHypothesis', [])}
                count = domains.setdefault(key, {'cases': 0, 'tp': 0, 'fp': 0, 'fn': 0, 'exact': 0})
                count['cases'] += 1
                count['tp'] += len(true & pred)
                count['fp'] += len(pred-true)
                count['fn'] += len(true-pred)
                count['exact'] += true == pred
    for count in domains.values():
        count['precision'] = count['tp']/max(1, count['tp']+count['fp'])
        count['recall'] = count['tp']/max(1, count['tp']+count['fn'])
        count['f1'] = 2*count['tp']/max(1, 2*count['tp']+count['fp']+count['fn'])
    output = {'metrics': metrics, 'domainHypothesisMetrics': domains, 'samples': captures,
              'timings': {k: timing([c[k] for c in captures]) for k in ('baselineMs', 'legacyMs', 'analysisMs')},
              'augmentation': args.augmentation, 'baselineEvaluation': report,
              'scope': 'pixel-only development ablation, no learned model or sample-memory inputs; not external blind test'}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(output, ensure_ascii=False, indent=2), encoding='utf8')
    if args.visual_every:
        manifest = json.loads((request.bundle/'dataset-manifest.json').read_text(encoding='utf8'))
        image_paths = {item['recordId']: request.bundle/item['image'] for item in manifest['records']
                       if item.get('dataset') == 'ideal-252'}
        visual_rows = []
        eligible_index = 0
        for capture in captures:
            label = labels[capture['recordId']]
            if args.visual_kind != 'all' and label.get('kind') != args.visual_kind:
                continue
            if eligible_index % args.visual_every:
                eligible_index += 1
                continue
            eligible_index += 1
            if args.visual_limit and len(visual_rows) >= args.visual_limit:
                break
            source = cv2.imdecode(np.fromfile(image_paths[capture['recordId']], np.uint8), cv2.IMREAD_COLOR)
            image, _ = normalize_capture(source)
            folder = args.output.with_suffix('')/f'{len(visual_rows)+1:03d}-{capture["recordId"]}'
            render_domain_visual(image, capture, label, folder/'affected-region.png')
            prediction_key = ('hope-prior-signed-mean'
                              if label.get('kind') == 'hope' and
                              'hope-prior-signed-mean' in capture['analysis']['variants']
                              else 'orientation-mean')
            (folder/'evidence.json').write_text(json.dumps({
                'kind': label.get('kind'),
                'status': 'experimental-unconfirmed',
                'predictionVariant': prediction_key,
                'affectedNodeHypothesis': capture['analysis']['variants'][prediction_key].get('affectedNodeHypothesis', []),
                'analysis': capture['analysis'],
            }, ensure_ascii=False, indent=2), encoding='utf8')
            visual_rows.append((folder.name, capture['recordId'], label.get('kind')))
        links = [f'<li>{record_id} ({kind}): <a href="{folder}/affected-region.png">Affected region</a> '
                 f'<a href="{folder}/evidence.json">Evidence</a></li>'
                 for folder, record_id, kind in visual_rows]
        (args.output.with_suffix('')/'index.html').write_text('<!doctype html><meta charset="utf-8">'
            '<title>Task119</title><h1>Pixel-only affected-area candidates</h1>'
            '<p>Hope domains have no core. Visuals show affected-node hypotheses only; no truth overlay.</p><ul>'
            +''.join(links)+'</ul>', encoding='utf8')
    print(json.dumps({'metrics': metrics, 'timings': output['timings'], 'domains': domains}, indent=2), flush=True)


if __name__ == '__main__':
    main()
