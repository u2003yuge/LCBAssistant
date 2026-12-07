"""Fresh pixel inference before annotations; paired core scale experiments."""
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
from recognition.native.core_scale_evidence import rank_core
from recognition.native.domain_tile_evidence import extract_tiles
from recognition.native.node_region_evidence import detect_node_regions

spec = importlib.util.spec_from_file_location('evaluation', ROOT/'tools/evaluate-blackstream-reproduction.py')
evaluation = importlib.util.module_from_spec(spec)
spec.loader.exec_module(evaluation)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, default=ROOT.parent/'outputs/task116-core-scale.json')
    parser.add_argument('--limit', type=int, default=0)
    parser.add_argument('--augmentation', default='none', choices=['none', 'letterbox', 'lowres', 'dim', 'occlusion'])
    parser.add_argument('--tiles', action='store_true')
    parser.add_argument('--tile-only', action='store_true')
    parser.add_argument('--visuals', type=int, default=0)
    parser.add_argument('--compact', action='store_true', help='Only canonical80 and conservative fallback')
    parser.add_argument('--atlas', action='store_true')
    parser.add_argument('--verify-atlas', action='store_true', help='Only reference versus compatible production atlas')
    args = parser.parse_args()
    os.environ['LCB_CORE_MATCHER'] = 'reference'
    os.environ['LCB_CORE_SCALE_REVIEW'] = 'off'
    captures = []
    original = node_attributes.recognize_core

    def probe(image, centers, pitch):
        started = time.perf_counter()
        baseline = original(image, centers, pitch)
        variants = {'baseline': {'prediction': baseline, 'ms': (time.perf_counter()-started)*1000}}
        cases = [] if args.tile_only else [('coherent', 0, .22), ('canonical64', 64, .22),
                                           ('canonical80', 80, .22), ('outer64', 64, .28)]
        if args.compact:
            cases = [('canonical80', 80, .22)]
        if args.verify_atlas:
            cases = []
        for name, scale, inner in cases:
            started = time.perf_counter()
            prediction = rank_core(image, centers, pitch, scale, inner)
            variants[name] = {'prediction': prediction, 'ms': (time.perf_counter()-started)*1000}
        if args.atlas or args.verify_atlas:
            for coherent in ((False,) if args.verify_atlas else (True, False)):
                started = time.perf_counter()
                prediction = rank_core(image, centers, pitch, 0, atlas=True, coherent=coherent)
                variants['atlas-coherent' if coherent else 'atlas-compatible'] = {
                    'prediction': prediction, 'ms': (time.perf_counter()-started)*1000}
        if 'canonical80' in variants:
            fallback = baseline if baseline and baseline.get('nodeId') else variants['canonical80']['prediction']
            variants['conservative80'] = {'prediction': fallback, 'ms': variants['baseline']['ms']+
                                          (0 if baseline and baseline.get('nodeId') else variants['canonical80']['ms'])}
        if args.tiles or args.tile_only:
            started = time.perf_counter()
            tiles = extract_tiles(image, centers, pitch)
            variants['tiles'] = {'prediction': {'candidates': tiles['candidates'], 'nodeId': None,
                                               'tileEvidence': tiles}, 'ms': (time.perf_counter()-started)*1000}
        captures.append({'variants': variants, 'centers': centers, 'pitch': pitch})
        if len(captures) <= args.visuals:
            folder = args.output.with_suffix('')/f'{len(captures):03d}'
            folder.mkdir(parents=True, exist_ok=True)
            canvas = image.copy()
            regions = detect_node_regions(image, centers, pitch)
            for ident, region in regions.items():
                box = region['observedBox']
                if box:
                    x, y, w, h = map(round, box)
                    cv2.rectangle(canvas, (x, y), (x+w, y+h), (255, 150, 40), 1)
            for line, name in enumerate(('baseline', 'canonical80')):
                if name not in variants:
                    continue
                prediction = variants[name]['prediction'] or {}
                for item in prediction.get('candidates', [])[:1]:
                    if 'box' not in item:
                        continue
                    x, y, w, h = map(round, item['box'])
                    color = (0, 200, 255) if name == 'baseline' else (220, 80, 255)
                    cv2.rectangle(canvas, (x, y), (x+w, y+h), color, 2)
                    cv2.putText(canvas, f'{name} {prediction["status"]} {item["nodeId"]}',
                                (12, 24+line*24), cv2.FONT_HERSHEY_SIMPLEX, .55, color, 1, cv2.LINE_AA)
            cv2.imencode('.png', canvas)[1].tofile(folder/'core-candidates.png')
            if 'tiles' in variants:
                canvas = image.copy()
                for cell in variants['tiles']['prediction']['tileEvidence']['cells']:
                    x, y, w, h = map(round, cell['box'])
                    cv2.rectangle(canvas, (x, y), (x+w, y+h), (120, 150, 180), 1)
                    cv2.putText(canvas, f't{cell["tile"]} {cell["score"]:.2f}',
                                (x+3, y+18), cv2.FONT_HERSHEY_SIMPLEX, .4, (80, 220, 255), 1, cv2.LINE_AA)
                cv2.imencode('.png', canvas)[1].tofile(folder/'tile-candidates-unconfirmed.png')
            (folder/'evidence.json').write_text(json.dumps({'variants': variants, 'nodeRegions': regions}, indent=2), encoding='utf8')
        return baseline

    node_attributes.recognize_core = probe
    request = argparse.Namespace(bundle=ROOT.parent/'blackstream-map-reproduction-20260906/blackstream-map-reproduction-20260906',
                                 datasets='ideal-252', limit=args.limit, uniform=True, input_mode='source',
                                 augmentation=args.augmentation, progress=25)
    try:
        report = evaluation.evaluate(request)
    finally:
        node_attributes.recognize_core = original
    assert len(captures) == len(report['records'])
    metrics = {}
    for row, capture in zip(report['records'], captures):
        capture['recordId'], capture['truth'] = row['recordId'], row['core']
        label = row['core']
        if not label or not label['eligible']:
            continue
        for name, variant in capture['variants'].items():
            group = metrics.setdefault(name, {})
            values = group.setdefault(label['kind'], {'total': 0, 'correct': 0, 'wrong': 0, 'rejected': 0, 'top1': 0})
            prediction = variant['prediction'] or {}
            values['total'] += 1
            accepted = evaluation.slot_from_id(prediction.get('nodeId'))
            values['correct'] += accepted == label['truth']
            values['wrong'] += accepted is not None and accepted != label['truth']
            values['rejected'] += accepted is None
            ranking = prediction.get('candidates', [])
            values['top1'] += bool(ranking) and evaluation.slot_from_id(ranking[0]['nodeId']) == label['truth']
    domain_metrics = {}
    if args.tiles or args.tile_only:
        # Domain labels are opened after every image prediction has completed.
        labels = evaluation.load_jsonl(request.bundle/'annotations/ideal/human-review-normalized.json')
        for capture in captures:
            label = labels[capture['recordId']]
            if not label.get('trainingRoles', {}).get('domainAppearance'):
                continue
            truth = {tuple(slot) for slot in label.get('domainSlots', [])}
            predicted = {tuple(evaluation.slot_from_id(ident)) for ident in
                         capture['variants']['tiles']['prediction']['tileEvidence'].get('affectedNodeHypothesis', [])}
            metric = domain_metrics.setdefault(label['kind'], {'cases': 0, 'tp': 0, 'fp': 0, 'fn': 0, 'exact': 0})
            metric['cases'] += 1
            metric['tp'] += len(truth & predicted)
            metric['fp'] += len(predicted-truth)
            metric['fn'] += len(truth-predicted)
            metric['exact'] += truth == predicted
        for metric in domain_metrics.values():
            metric['precision'] = metric['tp']/max(1, metric['tp']+metric['fp'])
            metric['recall'] = metric['tp']/max(1, metric['tp']+metric['fn'])
            metric['f1'] = 2*metric['tp']/max(1, 2*metric['tp']+metric['fp']+metric['fn'])
    for name, group in metrics.items():
        times = [c['variants'][name]['ms'] for c in captures]
        group['timingMs'] = {'mean': float(np.mean(times)), 'p50': float(np.percentile(times, 50)),
                             'p95': float(np.percentile(times, 95))}
    paired = {}
    for name in metrics:
        disagreements, max_score_error, max_box_error = [], 0., 0.
        if not name.startswith('atlas'):
            continue
        for capture in captures:
            baseline = capture['variants']['baseline']['prediction']
            prediction = capture['variants'][name]['prediction']
            if baseline['nodeId'] != prediction['nodeId'] or baseline['status'] != prediction['status']:
                disagreements.append(capture['recordId'])
            for a, b in zip(baseline['candidates'], prediction['candidates'][:3]):
                if a['nodeId'] != b['nodeId']:
                    disagreements.append(capture['recordId'])
                max_score_error = max(max_score_error, abs(a['score']-b['score']))
                if a.get('box') and b.get('box'):
                    max_box_error = max(max_box_error, float(np.max(np.abs(np.asarray(a['box'])-b['box']))))
        paired[name] = {'disagreementRecords': sorted(set(disagreements)), 'maxTop3ScoreError': max_score_error,
                        'maxTop3BoxError': max_box_error}
    output = {'metrics': metrics, 'domainHypothesisMetrics': domain_metrics, 'samples': captures,
              'paired': paired, 'augmentation': args.augmentation,
              'scope': 'paired pixel-only core ablation; development dataset, not external blind validation',
              'baselineEvaluation': report}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(output, ensure_ascii=False, indent=2), encoding='utf8')
    if args.visuals:
        links = []
        for index, capture in enumerate(captures[:args.visuals], 1):
            prefix = f'{index:03d}'
            links.append(f'<li>{prefix} {capture["recordId"]}: <a href="{prefix}/core-candidates.png">core candidates</a>'
                         +(f' | <a href="{prefix}/tile-candidates-unconfirmed.png">unconfirmed tiles</a>' if args.tiles or args.tile_only else '')
                         +f' | <a href="{prefix}/evidence.json">pixel evidence</a></li>')
        (args.output.with_suffix('')/'index.html').write_text('<!doctype html><meta charset="utf-8">'
            '<title>Task116 pixel evidence</title><h1>Core and directional tile candidates</h1>'
            '<p>Blue: observed Canny contours. Yellow / pink: core candidates; confirmation status shown. '
            'Tile hypotheses are unconfirmed. No ground truth overlay.</p><ul>'+''.join(links)+'</ul>', encoding='utf8')
    print(json.dumps(metrics, indent=2), flush=True)


if __name__ == '__main__':
    main()
