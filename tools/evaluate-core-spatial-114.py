"""Capture-disjoint offline learning experiment, never a production dependency.

All image features and baseline predictions are recomputed before labels open.
Each test capture is excluded from fitted heads; labels only train other groups
and score the completed held-out prediction. No exemplar/model is deployed.
"""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import statistics
import sys
import time

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native import node_attributes
from recognition.native.core_spatial_features import extract, hud_features, standardized, domain_candidates
from recognition.native.domain_boundary_evidence import extract_boundary
from recognition.native.node_region_evidence import detect_node_regions

spec = importlib.util.spec_from_file_location('evaluation', ROOT/'tools/evaluate-blackstream-reproduction.py')
evaluation = importlib.util.module_from_spec(spec)
spec.loader.exec_module(evaluation)


def split_groups(groups, folds=5):
    unique = sorted(set(groups), key=lambda x: hashlib.sha256(x.encode()).hexdigest())
    return {group: i % folds for i, group in enumerate(unique)}


def fit_head(captures, labels, training, target, feature_width=304):
    xs, ys, weights = [], [], []
    group_counts = {}
    for index in training:
        group = labels[index]['captureGroup']
        group_counts[group] = group_counts.get(group, 0)+1
    for index in training:
        label, capture = labels[index], captures[index]
        role = 'sourceAppearance' if target == 'source' else 'domainAppearance'
        if not label.get('trainingRoles', {}).get(role, False):
            continue
        slots = [evaluation.slot_from_id(i) for i in capture['ids']]
        wanted = [label['sourceSlot']] if target == 'source' else label.get('domainSlots', [])
        y = np.asarray([1. if slot in wanted else -1. for slot in slots])
        positive, negative = np.sum(y > 0), np.sum(y < 0)
        if not positive or not negative:
            continue
        w = np.where(y > 0, .5/positive, .5/negative)/group_counts[label['captureGroup']]
        xs.append(capture['features'][:, :feature_width])
        ys.append(y)
        weights.append(w)
    if not xs:
        raise ValueError('No usable training captures')
    x, y, w = np.concatenate(xs).astype(float), np.concatenate(ys), np.concatenate(weights)
    return fit_ridge(x, y, w)


def fit_ridge(x, y, w):
    w = w/w.sum()
    mean = np.sum(x*w[:, None], axis=0)
    scale = np.sqrt(np.sum((x-mean)**2*w[:, None], axis=0))
    scale = np.maximum(scale, .01)
    z = np.column_stack(((x-mean)/scale, np.ones(len(x))))
    penalty = np.eye(z.shape[1])*.1
    penalty[-1, -1] = 0
    beta = np.linalg.solve(z.T @ (w[:, None]*z)+penalty, z.T @ (w*y))
    return {'mean': mean, 'scale': scale, 'beta': beta}


def score_head(features, model):
    return ((features[..., :len(model['mean'])]-model['mean'])/model['scale']) @ model['beta'][:-1]+model['beta'][-1]


def predict(capture, heads):
    source = score_head(capture['features'], heads['source'])
    domain = score_head(capture['features'], heads['domain'])
    scores = {'appearance': source}
    for metric in ('manhattan', 'euclidean'):
        geometry, _ = domain_candidates(capture['ids'], domain, metric)
        scores[metric] = standardized(source)+standardized(geometry)
        scores[metric+'-domain-only'] = standardized(geometry)
        fitted, _ = domain_candidates(capture['ids'], domain, metric, objective='squared-error')
        scores[metric+'-domain-fit'] = standardized(fitted)
    if capture.get('boundary'):
        boundary = np.asarray([capture['boundary']['scores'][ident] for ident in capture['ids']])
        scores['boundary-only'] = standardized(boundary)
        scores['boundary-domain-fit'] = scores['manhattan-domain-fit']+standardized(boundary)
    output = {}
    for name, values in scores.items():
        order = np.argsort(-values, kind='stable')
        margin = float(values[order[0]]-values[order[1]]) if len(order) > 1 else 0.
        accepted = margin >= .5
        output[name] = {'top1': capture['ids'][order[0]],
                        'nodeId': capture['ids'][order[0]] if accepted else None,
                        'margin': margin, 'status': 'confirmed' if accepted else 'ambiguous',
                        'ranking': [{'nodeId': capture['ids'][i], 'score': float(values[i])} for i in order]}
    agreed = (output['appearance']['top1'] == output['manhattan-domain-only']['top1']
              == output['manhattan']['top1'])
    consensus = dict(output['manhattan'])
    if not agreed:
        consensus.update(nodeId=None, status='ambiguous')
    output['consensus'] = consensus
    return output


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, default=ROOT.parent/'outputs/task115-boundary.json')
    args = parser.parse_args()
    captures = []
    original = node_attributes.recognize_core
    process_original = evaluation.native.process

    def process_with_boxes(request):
        result = process_original(request)
        if captures:
            captures[-1]['textRegions'] = [{'id': item['id'], 'roi': item.get('roi'),
                                            'bounds': (item.get('textEvidence') or {}).get('tightBounds'),
                                           'text': item.get('text')}
                                           for item in result.get('results', []) if item['id'].startswith('node:')]
            captures[-1]['coreDetection'] = result.get('coreDetection')
            captures[-1]['areaEffect'] = result.get('areaEffect')
        return result

    def probe(image, centers, pitch):
        baseline = original(image, centers, pitch)
        started = time.perf_counter()
        capture = extract(image, centers, pitch, include_luminance=True)
        capture.update(hud=hud_features(image), featureMs=(time.perf_counter()-started)*1000,
                       baseline=baseline)
        boundary_started = time.perf_counter()
        boundary = extract_boundary(image, centers, pitch)
        boundary.pop('edges')
        capture.update(boundary=boundary, boundaryMs=(time.perf_counter()-boundary_started)*1000,
                       centers=centers, pitch=pitch, nodeRegions=detect_node_regions(image, centers, pitch))
        captures.append(capture)
        return baseline

    node_attributes.recognize_core = probe
    evaluation.native.process = process_with_boxes
    bundle = ROOT.parent/'blackstream-map-reproduction-20260906/blackstream-map-reproduction-20260906'
    request = argparse.Namespace(bundle=bundle, datasets='ideal-252', limit=0, uniform=False,
                                 input_mode='source', augmentation='none', progress=25,
                                 output=args.output.with_name(args.output.stem+'-baseline.json'))
    try:
        report = evaluation.evaluate(request)
    finally:
        node_attributes.recognize_core = original
        evaluation.native.process = process_original
    args.output.parent.mkdir(parents=True, exist_ok=True)
    request.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf8')
    # Training annotations are opened only after all pixel features are complete.
    annotations = evaluation.load_jsonl(bundle/'annotations/ideal/human-review-normalized.json')
    labels = [annotations[row['recordId']] for row in report['records']]
    folds = split_groups([item['captureGroup'] for item in labels])
    predictions, score_times, training_log, kind_predictions, domain_predictions = {}, [], [], {}, {}
    for fold in range(5):
        training = [i for i, item in enumerate(labels) if folds[item['captureGroup']] != fold]
        testing = [i for i, item in enumerate(labels) if folds[item['captureGroup']] == fold]
        train_groups = {labels[i]['captureGroup'] for i in training}
        test_groups = {labels[i]['captureGroup'] for i in testing}
        assert not train_groups & test_groups
        heads = {name: fit_head(captures, labels, training, name) for name in ('source', 'domain')}
        separate = {kind: {name: fit_head(captures, labels,
                                         [i for i in training if labels[i]['kind'] == kind], name)
                           for name in ('source', 'domain')} for kind in ('source', 'hope')}
        luma = {kind: {name: fit_head(captures, labels,
                                    [i for i in training if labels[i]['kind'] == kind], name, 368)
                      for name in ('source', 'domain')} for kind in ('source', 'hope')}
        counts = {group: sum(labels[i]['captureGroup'] == group for i in training) for group in train_groups}
        y = np.asarray([1. if labels[i]['kind'] == 'hope' else -1. for i in training])
        hud_weights = np.asarray([1/counts[labels[i]['captureGroup']] for i in training])
        for value in (-1, 1):
            hud_weights[y == value] /= hud_weights[y == value].sum()
        hud = fit_ridge(np.asarray([captures[i]['hud'] for i in training], dtype=float), y, hud_weights)
        training_log.append({'fold': fold, 'trainGroups': sorted(train_groups), 'testGroups': sorted(test_groups),
                             'trainImages': len(training), 'testImages': len(testing)})
        for index in testing:
            started = time.perf_counter()
            predictions[index] = predict(captures[index], heads)
            kind_score = float(score_head(captures[index]['hud'], hud))
            kind = 'hope' if kind_score > 0 else 'source'
            kind_predictions[index] = {'kind': kind, 'score': kind_score}
            routed = predict(captures[index], separate[kind])
            predictions[index].update({'routed-'+name: value for name, value in routed.items()})
            luminance = predict(captures[index], luma[kind])
            observed = score_head(captures[index]['features'], luma[kind]['domain'])
            domain_predictions[index] = dict(zip(captures[index]['ids'], map(float, observed)))
            predictions[index].update({'luma-routed-'+name: value for name, value in luminance.items()})
            # Preserve a confirmed baseline; recover only when independent heads agree.
            baseline = captures[index]['baseline']
            fallback = dict(luminance['consensus'])
            if baseline['nodeId'] is not None:
                fallback.update(nodeId=baseline['nodeId'], top1=baseline['candidates'][0]['nodeId'],
                                margin=baseline['margin'], status=baseline['status'])
            predictions[index]['baseline-consensus'] = fallback
            score_times.append((time.perf_counter()-started)*1000)
        print(f'fold {fold}: train {len(training)}, test {len(testing)}', flush=True)
    metrics, samples, domain_metrics = {}, [], {}
    for index, (row, capture, label) in enumerate(zip(report['records'], captures, labels)):
        baseline = capture['baseline']
        variants = {'baseline': {'nodeId': baseline['nodeId'],
                                 'top1': baseline['candidates'][0]['nodeId'], 'margin': baseline['margin']},
                    **predictions[index]}
        samples.append({'recordId': row['recordId'], 'captureGroup': label['captureGroup'],
                        'fold': folds[label['captureGroup']], 'core': row['core'],
                        'featureMs': capture['featureMs'], 'boxes': dict(zip(capture['ids'], capture['boxes'])),
                        'kindPrediction': kind_predictions[index],
                        'domainScores': domain_predictions[index], 'boundary': capture['boundary'],
                        'centers': capture['centers'], 'pitch': capture['pitch'], 'nodeRegions': capture['nodeRegions'],
                        'textRegions': capture.get('textRegions', []),
                        'coreDetection': capture.get('coreDetection'),
                        'areaEffect': capture.get('areaEffect'),
                        'variants': variants})
        if label.get('domainVisibility') == 'visible' and not label.get('structureIssue'):
            predicted_domain = {tuple(evaluation.slot_from_id(ident)) for ident, score in domain_predictions[index].items()
                                if score > 0}
            truth_domain = {tuple(slot) for slot in label.get('domainSlots', [])}
            counts = domain_metrics.setdefault(label['kind'], {'cases': 0, 'tp': 0, 'fp': 0, 'fn': 0, 'exact': 0})
            counts['cases'] += 1
            counts['tp'] += len(predicted_domain & truth_domain)
            counts['fp'] += len(predicted_domain-truth_domain)
            counts['fn'] += len(truth_domain-predicted_domain)
            counts['exact'] += predicted_domain == truth_domain
        if not row['core']['eligible']:
            continue
        for name, prediction in variants.items():
            key = label['kind']+'/'+name
            counter = metrics.setdefault(key, {'cases': 0, 'hits': 0, 'top1Hits': 0, 'rejected': 0,
                                               'wrongAccepted': 0, 'missingTruthCrop': 0})
            hit = evaluation.slot_from_id(prediction['nodeId']) == label['sourceSlot']
            counter['cases'] += 1
            counter['hits'] += hit
            counter['top1Hits'] += evaluation.slot_from_id(prediction['top1']) == label['sourceSlot']
            counter['rejected'] += prediction['nodeId'] is None
            counter['wrongAccepted'] += prediction['nodeId'] is not None and not hit
            counter['missingTruthCrop'] += label['sourceSlot'] not in [evaluation.slot_from_id(i) for i in capture['ids']]
    def timing(values):
        return {'meanMs': statistics.mean(values), 'p50Ms': evaluation.percentile(values, .5),
                'p95Ms': evaluation.percentile(values, .95)}
    for counts in domain_metrics.values():
        counts['precision'] = counts['tp']/max(1, counts['tp']+counts['fp'])
        counts['recall'] = counts['tp']/max(1, counts['tp']+counts['fn'])
        counts['f1'] = 2*counts['tp']/max(1, 2*counts['tp']+counts['fp']+counts['fn'])
    output = {'scope': 'offline 5-fold capture-group experiment, not production; no test labels at prediction',
              'featureDimensions': {'base': 304, 'luminance': 368}, 'ridgePenalty': .1, 'provisionalMargin': .5,
              'kindHits': sum(kind_predictions[i]['kind'] == labels[i]['kind'] for i in predictions),
              'kindCases': len(predictions),
              'metrics': metrics, 'folds': training_log,
              'domainMetrics': domain_metrics, 'boundaryTiming': timing([c['boundaryMs'] for c in captures]),
              'featureTiming': timing([c['featureMs'] for c in captures]), 'scoreTiming': timing(score_times),
              'baselinePipelineTiming': report['pipelineTiming'], 'sourceHashes': report['sourceHashes'],
              'toolHash': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(), 'samples': samples}
    args.output.write_text(json.dumps(output, ensure_ascii=False, indent=2), encoding='utf8')
    print(json.dumps({k: v for k, v in output.items() if k not in {'samples', 'folds', 'sourceHashes'}},
                     ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
