"""Evaluate the native recognizer on the blackstream reproduction bundle.

Inference is deliberately completed before any annotation is opened.  The
bundle's manifest is used only to locate pixels; template ids, slots and
labels are read afterwards for scoring.
"""
from __future__ import annotations

import argparse
import base64
import json
import hashlib
import os
import statistics
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native import paddleocr_recognizer as native  # noqa: E402


def percentile(values, fraction):
    values = sorted(values)
    if not values:
        return 0.0
    return float(values[min(len(values) - 1, round((len(values) - 1) * fraction))])


def load_jsonl(path):
    if path.suffix == '.json':
        content = json.loads(path.read_text(encoding='utf-8'))
        return {item['id']: item for item in content['records']}
    out = {}
    with path.open(encoding="utf-8") as handle:
        for line in handle:
            if line.strip():
                item = json.loads(line)
                key = item.get("record_id") or item.get("record_uid") or item.get("id")
                if key:
                    out[key] = item
    return out


def construction_id(template_id, template_map=None):
    """Map a bundle template to the project's public id.

    The ordinal in F1-Txx is not the same as the public letter order.  When
    available, exact occupied-slot/edge topology matching is authoritative;
    ordinal conversion remains a compatibility fallback for incomplete data.
    """
    if template_map and template_id in template_map:
        return template_map[template_id]
    if not isinstance(template_id, str) or "-T" not in template_id:
        return None
    try:
        floor, ordinal = template_id.split("-T", 1)
        floor = int(floor.removeprefix("F"))
        ordinal = int(ordinal)
        if floor < 1 or ordinal < 1 or ordinal > 26:
            return None
        return f"{floor}{chr(ord('a') + ordinal - 1)}"
    except (TypeError, ValueError):
        return None


def build_template_map(bundle, catalog):
    """Resolve dataset F*-T* ids to project ids by topology, not numbering."""
    paths = [bundle / "annotations" / "reviewed" / "templates.json",
             bundle / "annotations" / "complex" / "templates.json"]
    templates = None
    for path in paths:
        if path.exists():
            templates = json.loads(path.read_text(encoding="utf-8")).get("templates", [])
            break
    if not templates:
        return {}
    def edge_key(value):
        parts = str(value).split("-")
        return (int(parts[2][1:]) - 1, int(parts[1][1:]) - 1)
    project = []
    for item in catalog:
        occupied = {(int(n["column"]) - 1, int(n["row"]) - 1) for n in item.get("nodes", [])}
        edges = {tuple(sorted((edge_key(a), edge_key(b)))) for a, b in item.get("edges", [])}
        project.append((item["id"], int(item.get("floor", 0)), occupied, edges))
    resolved = {}
    for item in templates:
        floor = int(str(item["template_id"]).split("-T", 1)[0][1:])
        occupied = {tuple(x) for x in item.get("occupied_slots", [])}
        edges = {tuple(sorted((tuple(a), tuple(b)))) for a, b in item.get("edges", [])}
        matches = [ident for ident, pfloor, po, pe in project if pfloor == floor and po == occupied and pe == edges]
        if len(matches) == 1:
            resolved[item["template_id"]] = matches[0]
    return resolved


def prediction_by_slot(result):
    rows = {}
    for item in result.get("results", []):
        ident = str(item.get("id", ""))
        if not ident.startswith("node:r"):
            continue
        try:
            row, col = ident.removeprefix("node:r").split("c", 1)
            rows[(int(row) - 1, int(col) - 1)] = canonical_label(item.get("text", ""))
        except ValueError:
            continue
    return rows


def canonical_label(value):
    value = str(value or '')
    return '林间空地' if value in {'空节点', '林间空地'} else value


def score_nodes(annotation, result):
    predicted = prediction_by_slot(result)
    expected = {}
    for node in annotation.get("nodes", []):
        slot = node.get("slot")
        typ = node.get("type", {})
        if not isinstance(slot, list) or len(slot) != 2:
            continue
        # Project labels to the public display names used by the recognizer.
        label = typ.get("label_zh") or typ.get("candidate") or ""
        expected[(int(slot[1]), int(slot[0]))] = canonical_label(label)
    hits = sum(predicted.get(slot) == truth for slot, truth in expected.items())
    tp = hits
    # A wrong class at an occupied slot is both a false positive and a miss.
    # Omitting these disagreements inflated F1 while exact accuracy stayed low.
    fp = len(predicted) - hits
    fn = len(expected) - hits
    confusion = Counter((truth, predicted.get(slot, "<missing>")) for slot, truth in expected.items())
    observations = {str(item.get('id')): item for item in result.get('results', [])}
    failures = Counter()
    icon_audit = Counter()
    slot_predictions = {}
    for (row, column), truth in expected.items():
        ident = f'node:r{row+1}c{column+1}'
        item = observations.get(ident)
        slot_predictions[ident] = {'truth':truth,'prediction':predicted.get((row,column),'<missing>')}
        if item and item.get('ocrBeforeIcon') is not None:
            before = canonical_label(item['ocrBeforeIcon'].get('text'))
            after = predicted.get((row,column))
            category = ('recovered' if after==truth and before!=truth else
                        'regressed' if before==truth and after!=truth else
                        'unchanged-correct' if before==truth else 'changed-still-wrong')
            icon_audit[category] += 1
            slot_predictions[ident].update(beforeIcon=before,
                skippedOcrFallback=bool(item.get('iconSkippedFallback')),iconChange=category)
            if item.get('iconSkippedFallback'):
                icon_audit['compared-to-primary-only'] += 1
        if predicted.get((row, column)) == truth:
            continue
        if item is None:
            failures['missing-slot'] += 1
        elif not (item.get('textEvidence') or {}).get('hasText') and truth != '林间空地':
            failures['text-gate-miss'] += 1
        elif canonical_label(item.get('text')) == '未知节点':
            failures['ocr-rejected'] += 1
        else:
            failures['wrong-class'] += 1
    return {
        "hits": hits,
        "expected": len(expected),
        "predicted": len(predicted),
        "tp": tp,
        "fp": fp,
        "fn": fn,
        "exact": hits == len(expected) and len(predicted) == len(expected),
        "confusion": {f"{a} => {b}": n for (a, b), n in confusion.items()},
        "failureStages": dict(failures),
        "iconAudit": dict(icon_audit),
        "slotPredictions": slot_predictions,
    }


class DeferredAnnotations:
    """Keep scoring data unopened until the first post-inference lookup."""
    def __init__(self, path):
        self.path, self.records = path, None

    def get(self, key, default=None):
        if self.records is None:
            self.records = load_jsonl(self.path)
        return self.records.get(key, default)

    def __getitem__(self, key):
        item = self.get(key)
        if item is None:
            raise KeyError(key)
        return item


def make_records(bundle, datasets):
    manifest = json.loads((bundle / "dataset-manifest.json").read_text(encoding="utf-8"))
    by_file = {}
    for record in manifest.get("records", []):
        if record.get("dataset") not in datasets:
            continue
        annotation_path = bundle / record["annotationFile"]
        key = str(annotation_path)
        if key not in by_file:
            by_file[key] = DeferredAnnotations(annotation_path)
    for record in manifest.get("records", []):
        if record.get("dataset") in datasets:
            yield record, by_file[str(bundle / record["annotationFile"])]


def slot_from_id(value):
    try:
        row, col = str(value).removeprefix('node:r').split('c')
        return [int(col)-1, int(row)-1]
    except ValueError:
        return None


def score_attributes(annotation, result):
    # Variant numbers are annotation vocabulary, never inference inputs.
    variants = {'BOSS_VARIANT_1': 'shsgzd', 'BOSS_VARIANT_2': 'shwksc',
                'BOSS_VARIANT_3': 'shdbjg', 'BOSS_VARIANT_4': 'cadejo'}
    expected = []
    for node in annotation.get('nodes', []):
        variant = (node.get('boss_variant') or {}).get('candidate')
        if variant in variants:
            expected.append((node['slot'], variants[variant]))
    predicted = {tuple(slot_from_id(x['nodeId'])): x['bossId'] for x in result.get('bosses', [])}
    boss = {'expected': len(expected), 'hits': sum(predicted.get(tuple(slot)) == label for slot, label in expected),
            'confusion': dict(Counter(f'{label} => {predicted.get(tuple(slot), "<missing>")}' for slot, label in expected))}
    core = None
    if 'sourceSlot' in annotation:
        observed = result.get('coreDetection') or {}
        eligible = (annotation.get('sourceSlot') is not None and not annotation.get('structureIssue')
                    and annotation.get('sourceVisibility') == 'visible')
        core = {'eligible': eligible, 'kind': annotation.get('kind'),
                'visibility': annotation.get('sourceVisibility'), 'truth': annotation.get('sourceSlot'),
                'predicted': slot_from_id(observed.get('nodeId')),
                'correct': slot_from_id(observed.get('nodeId')) == annotation.get('sourceSlot') if eligible else None}
    return boss, core


def score_node_markers(annotation, result):
    """Score right-upper node markers by projected fixed-grid slot."""
    truth = {}
    for node in annotation.get('nodes', []):
        slot = node.get('slot')
        if not isinstance(slot, list) or len(slot) != 2:
            continue
        marker = node.get('node_marker') or {}
        marker_id = marker.get('candidate') or (node.get('marker_id') or {}).get('candidate')
        truth[(int(slot[1]), int(slot[0]))] = marker_id
    predicted, statuses, candidates = {}, {}, {}
    for item in (result.get('nodeMarkers') or {}).get('markers', []):
        slot = slot_from_id(item.get('nodeId'))
        if slot is None:
            continue
        key = (int(slot[1]), int(slot[0]))
        predicted[key] = item.get('markerId')
        statuses[key] = item.get('status', 'unknown')
        candidates[key] = set(item.get('candidates') or [])
    positives = {k: v for k, v in truth.items() if v}
    detections = {k for k, status in statuses.items() if status in {'confirmed', 'ambiguous'}}
    tp = sum(k in detections for k in positives)
    fp = sum(k not in positives for k in detections)
    fn = sum(k not in detections for k in positives)
    strict = sum(predicted.get(k) == v for k, v in positives.items())
    equiv = sum((predicted.get(k) == v) or v in candidates.get(k, set()) or
                ({predicted.get(k), v} <= {'rogue_6_bubble_02', 'rogue_6_bubble_03'})
                for k, v in positives.items())
    def prediction_label(key):
        return predicted.get(key) or ('|'.join(sorted(candidates.get(key, set()))) or '<none>')
    confusion = Counter(f'{truth.get(k) or "<none>"} => {prediction_label(k)}' for k in truth)
    prediction_distribution = Counter()
    for key in detections:
        prediction_distribution[prediction_label(key)] += 1
    return {
        'truthAvailable': bool(truth), 'truthSlotCount': len(truth),
        'positiveExpected': len(positives), 'positivePredicted': len(detections),
        'tp': tp, 'fp': fp, 'fn': fn,
        'precision': tp / max(1, tp + fp), 'recall': tp / max(1, tp + fn),
        'f1': 2 * tp / max(1, 2 * tp + fp + fn),
        'strictIdentityHits': strict, 'strictIdentityAccuracy': strict / max(1, len(positives)),
        'equivalenceIdentityHits': equiv, 'equivalenceIdentityAccuracy': equiv / max(1, len(positives)),
        'ambiguous': sum(s == 'ambiguous' for s in statuses.values()),
        'unknown': sum(s == 'unknown' for s in statuses.values()),
        'predictionDistribution': dict(prediction_distribution), 'confusion': dict(confusion),
    }


def augment_frame(source, kind):
    if kind == 'letterbox':
        h, w = source.shape[:2]
        return cv2.copyMakeBorder(source, h//7, h//9, w//6, w//8, cv2.BORDER_CONSTANT)
    if kind == 'lowres':
        return cv2.resize(source, (640, max(1, round(source.shape[0]*640/source.shape[1]))), interpolation=cv2.INTER_AREA)
    if kind == 'dim':
        return np.clip(source.astype(np.float32)*.60+12, 0, 255).astype(np.uint8)
    if kind == 'occlusion':
        source = source.copy()
        h, w = source.shape[:2]
        source[round(h*.30):round(h*.60), round(w*.70):round(w*.95)] = 24
    return source


def evaluate(args):
    revision = {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
                for p in sorted((ROOT/'recognition/native').glob('*.py'))}
    config_bytes = {name: (ROOT/'config'/name).read_bytes()
                    for name in ('node-recognition.json','map-constructions.json')}
    catalog = json.loads(config_bytes['map-constructions.json'])
    template_map = build_template_map(args.bundle, catalog["constructions"])
    node_config = json.loads(config_bytes['node-recognition.json'])
    lexicon = sorted({x["displayName"] for x in node_config["templates"]})
    rows = []
    dataset_rows = list(make_records(args.bundle, set(args.datasets.split(","))))
    if args.limit:
        dataset_rows = (dataset_rows[::max(1, len(dataset_rows)//args.limit)][:args.limit]
                        if getattr(args, 'uniform', False) else dataset_rows[: args.limit])
    for index, (manifest_record, annotations) in enumerate(dataset_rows, 1):
        image_path = args.bundle / manifest_record["image"]
        # No annotation is consulted before this request returns.
        outer_started = time.perf_counter()
        input_mode = getattr(args, 'input_mode', 'normalized')
        augmentation = getattr(args, 'augmentation', 'none')
        encoded = base64.b64encode(image_path.read_bytes()).decode('ascii')
        if input_mode == 'normalized' or augmentation != 'none':
            source = augment_frame(native.decode_image(encoded, full_resolution=input_mode == 'source'), augmentation)
            source_shape = source.shape
            if input_mode == 'normalized':
                source, _ = native.normalize_input_frame(source)
            ok, encoded_bytes = cv2.imencode('.png', source)
            if not ok:
                raise RuntimeError(f'unable to encode evaluation image: {image_path}')
            encoded = base64.b64encode(encoded_bytes.tobytes()).decode('ascii')
        started = time.perf_counter()
        result = native.process({
            "imageDataUrl": encoded,
            "normalizeFrame": input_mode == 'source',
            "recognizeConstruction": True,
            "autoNodeSemantics": True,
            "constructionCatalog": catalog["constructions"],
            "nodeLexicon": lexicon,
            "recognizeCore": manifest_record['dataset'] == 'ideal-252',
            "recognizeNodeMarkers": True,
            "diagnosticDomainConsensus": bool(getattr(args, 'diagnostic_domain_consensus', False)),
        })
        elapsed = (time.perf_counter() - started) * 1000.0
        record_id = manifest_record["recordId"]
        annotation = annotations.get(record_id)
        item = {
            "dataset": manifest_record["dataset"],
            "recordId": record_id,
            "prediction": result.get("autoConstructionId"),
            "top3": result.get("constructionRanking", {}).get("candidates", [])[:3],
            "elapsedMs": elapsed,
            "pipelineMs": (time.perf_counter()-outer_started)*1000,
            "provider": native.REC_SESSION.get_providers()[0],
            "annotationAvailable": annotation is not None,
            "stages": result.get('timings'),
            "iconReview": result.get('iconReview'),
            "suffixReview": result.get('suffixReview'),
            "floorEvidence": result.get('constructionRanking', {}).get('floorEvidence'),
            "floorApplied": result.get('constructionRanking', {}).get('floorApplied', False),
            "geometryTop1": result.get('constructionRanking', {}).get('geometryTop1'),
            "unsupportedFloor": result.get('constructionRanking', {}).get('unsupportedFloor', False),
            "registration": {k: v for k, v in result.get('constructionRanking', {}).get('registration', {}).items()
                             if k != 'anchors'},
            "domainConsensusEvidence": result.get('domainConsensusEvidence'),
            "nodeMarkers": result.get('nodeMarkers'),
        }
        if annotation is not None:
            assignment = annotation.get('template_assignment', {})
            truth_template = assignment.get('template_id') or assignment.get('target_template_id')
            truth_construction = construction_id(truth_template, template_map)
            item["truthConstruction"] = truth_construction
            item['truthFloor'] = next((c.get('floor') for c in catalog['constructions']
                                       if c['id'] == truth_construction), None)
            item["constructionCorrect"] = truth_construction == item["prediction"] if truth_construction else None
            item["constructionTop3Correct"] = any(x.get("id") == truth_construction for x in item["top3"]) if truth_construction else None
            if annotation.get('nodes'):
                item["nodes"] = score_nodes(annotation, result)
                if getattr(args, 'augmentation', 'none') == 'occlusion':
                    h, w = source_shape[:2]
                    visible_nodes = [n for n in annotation['nodes'] if n.get('pixel_anchor') and not (
                        .70*w <= n['pixel_anchor']['x'] <= .95*w and .30*h <= n['pixel_anchor']['y'] <= .60*h)]
                    item['visibleNodes'] = score_nodes({'nodes': visible_nodes}, result)
            item['boss'], item['core'] = score_attributes(annotation, result)
            item['nodeMarkers'] = score_node_markers(annotation, result)
            item['labelStatus'] = manifest_record.get('labelStatus')
            item['annotationStatus'] = annotation.get('status')
        rows.append(item)
        if args.progress and (index == 1 or index % args.progress == 0):
            print(f"processed {index}/{len(dataset_rows)}", file=sys.stderr)
    supervised = [x for x in rows if x.get("truthConstruction")]
    node_rows = [x for x in rows if x.get("nodes")]
    hits = sum(x["nodes"]["hits"] for x in node_rows)
    expected = sum(x["nodes"]["expected"] for x in node_rows)
    predicted = sum(x["nodes"]["predicted"] for x in node_rows)
    tp = sum(x["nodes"]["tp"] for x in node_rows)
    fp = sum(x["nodes"]["fp"] for x in node_rows)
    fn = sum(x["nodes"]["fn"] for x in node_rows)
    conditional = [x for x in node_rows if x.get("constructionCorrect") is True]
    ch = sum(x["nodes"]["hits"] for x in conditional)
    ce = sum(x["nodes"]["expected"] for x in conditional)
    cp = sum(x["nodes"]["predicted"] for x in conditional)
    construction_confusion = defaultdict(Counter)
    node_confusion = Counter()
    for x in supervised:
        construction_confusion[x["truthConstruction"]][x.get("prediction", "<none>")] += 1
    for x in node_rows:
        node_confusion.update({k: v for k, v in x["nodes"]["confusion"].items()})
    timings = [x["elapsedMs"] for x in rows]
    metrics = {
        "constructionTop1Accuracy": sum(bool(x.get("constructionCorrect")) for x in supervised) / max(1, len(supervised)),
        "constructionTop3Accuracy": sum(bool(x.get("constructionTop3Correct")) for x in supervised) / max(1, len(supervised)),
        "constructionCases": len(supervised),
        "nodeHits": hits, "nodeExpected": expected, "nodePredicted": predicted,
        "nodeAccuracy": hits / max(1, expected),
        "nodePrecision": tp / max(1, tp + fp), "nodeRecall": tp / max(1, tp + fn),
        "nodeF1": 2 * tp / max(1, 2 * tp + fp + fn),
        "conditionalNodeF1": 2 * ch / max(1, cp + ce),
        "conditionalConstructionCorrectCases": len(conditional),
        "exactNodeMapAccuracy": sum(bool(x["nodes"]["exact"]) for x in node_rows) / max(1, len(node_rows)),
    }
    bosses = [x['boss'] for x in rows if x.get('boss') and x['boss']['expected']]
    cores = [x['core'] for x in rows if x.get('core') and x['core']['eligible']]
    metrics.update({'bossCases': sum(x['expected'] for x in bosses),
                    'bossHits': sum(x['hits'] for x in bosses),
                    'bossAccuracy': sum(x['hits'] for x in bosses)/sum(x['expected'] for x in bosses) if bosses else None,
                    'coreCases': len(cores), 'coreHits': sum(bool(x['correct']) for x in cores),
                    'coreAccuracy': sum(bool(x['correct']) for x in cores)/len(cores) if cores else None,
                    'ambiguousCount': sum(bool(x['top3'] and x['top3'][0].get('ambiguous')) for x in rows)})
    marker_rows = [x['nodeMarkers'] for x in rows if x.get('nodeMarkers')]
    if marker_rows:
        marker_tp = sum(x['tp'] for x in marker_rows); marker_fp = sum(x['fp'] for x in marker_rows); marker_fn = sum(x['fn'] for x in marker_rows)
        marker_truth_slots = sum(x.get('truthSlotCount', 0) for x in marker_rows)
        marker_expected = sum(x['positiveExpected'] for x in marker_rows)
        prediction_distribution = Counter()
        for row in marker_rows:
            prediction_distribution.update(row.get('predictionDistribution', {}))
        metrics['nodeMarker'] = {
            'truthAvailable': marker_truth_slots > 0, 'truthSlotCount': marker_truth_slots,
            'positiveExpected': marker_expected,
            'positivePredicted': sum(x['positivePredicted'] for x in marker_rows),
            'tp': marker_tp, 'fp': marker_fp, 'fn': marker_fn,
            'precision': marker_tp / (marker_tp + marker_fp) if marker_truth_slots and marker_tp + marker_fp else None,
            'recall': marker_tp / (marker_tp + marker_fn) if marker_truth_slots and marker_tp + marker_fn else None,
            'f1': 2 * marker_tp / (2 * marker_tp + marker_fp + marker_fn) if marker_truth_slots and 2 * marker_tp + marker_fp + marker_fn else None,
            'strictIdentityAccuracy': sum(x['strictIdentityHits'] for x in marker_rows) / marker_expected if marker_expected else None,
            'equivalenceIdentityAccuracy': sum(x['equivalenceIdentityHits'] for x in marker_rows) / marker_expected if marker_expected else None,
            'ambiguous': sum(x['ambiguous'] for x in marker_rows), 'unknown': sum(x['unknown'] for x in marker_rows),
            'predictionDistribution': dict(prediction_distribution),
            'confusion': dict(Counter({k: sum(row['confusion'].get(k, 0) for row in marker_rows) for k in set().union(*(row['confusion'] for row in marker_rows))}))
        }
    failure_stages = Counter()
    conditional_failure_stages = Counter()
    for row in node_rows:
        failure_stages.update(row['nodes'].get('failureStages', {}))
        if row.get('constructionCorrect'):
            conditional_failure_stages.update(row['nodes'].get('failureStages', {}))
    metrics['nodeFailureStages'] = dict(failure_stages)
    metrics['conditionalNodeFailureStages'] = dict(conditional_failure_stages)
    icon_audit = Counter()
    for row in node_rows:
        icon_audit.update(row['nodes'].get('iconAudit',{}))
    metrics['iconAudit'] = dict(icon_audit)
    floor_rows = [x for x in rows if x.get('truthFloor') is not None]
    floor_confirmed = [x for x in floor_rows if (x.get('floorEvidence') or {}).get('status') == 'confirmed']
    floor_hits = sum(x['floorEvidence'].get('floor') == x['truthFloor'] for x in floor_confirmed)
    metrics.update({'floorCases': len(floor_rows), 'floorConfirmed': len(floor_confirmed),
                    'floorHits': floor_hits,
                    'floorCoverage': len(floor_confirmed)/len(floor_rows) if floor_rows else None,
                    'floorAcceptedAccuracy': floor_hits/len(floor_confirmed) if floor_confirmed else None,
                    'floorWrongAccepted': len(floor_confirmed)-floor_hits})
    if not supervised:
        metrics['constructionTop1Accuracy'] = metrics['constructionTop3Accuracy'] = None
    if not node_rows:
        for key in ('nodeAccuracy','nodePrecision','nodeRecall','nodeF1','conditionalNodeF1','exactNodeMapAccuracy'):
            metrics[key] = None
    visible = [x['visibleNodes'] for x in rows if x.get('visibleNodes')]
    if visible:
        metrics['visibleNodeHits'] = sum(x['hits'] for x in visible)
        metrics['visibleNodeExpected'] = sum(x['expected'] for x in visible)
        metrics['visibleNodeAccuracy'] = metrics['visibleNodeHits']/max(1,metrics['visibleNodeExpected'])
    return {
        "scope": "blackstream reproduction dataset native recognition",
        "sourceHashes": revision,
        "configHashes": {name: hashlib.sha256(content).hexdigest() for name,content in config_bytes.items()},
        "datasets": args.datasets.split(","), "sampleCount": len(rows),
        "provider": native.REC_SESSION.get_providers()[0],
        "configuration": {"gridMode": os.environ.get('LCB_GRID_MODE', 'adaptive'),
                          "frameMode": os.environ.get('LCB_FRAME_MODE', 'content'),
                          "partialGrid": os.environ.get('LCB_PARTIAL_GRID', 'auto'),
                          "augmentation": getattr(args, 'augmentation', 'none'),
                          "inputMode": getattr(args, 'input_mode', 'normalized'),
                          "sourceNodeOcr": os.environ.get('LCB_SOURCE_OCR', 'off'),
                          "anchorWorkers": os.environ.get('LCB_ANCHOR_WORKERS', '4'),
                          "lowresEnhance": os.environ.get('LCB_OCR_LOWRES_ENHANCE', '0'),
                          "labChroma": os.environ.get('LCB_LAB_CHROMA', 'legacy'),
                          "geometryContrast": os.environ.get('LCB_GEOMETRY_CONTRAST', 'percentile'),
                          "nodeIcons": os.environ.get('LCB_NODE_ICONS', 'auto'),
                          "iconColor": os.environ.get('LCB_ICON_COLOR', '1'),
                          "iconSchedule": os.environ.get('LCB_ICON_SCHEDULE', 'primary'),
                          "iconWorkers": os.environ.get('LCB_ICON_WORKERS', '4'),
                          "iconTemplateBlur": os.environ.get('LCB_ICON_TEMPLATE_BLUR', '0'),
                          "iconAlpha": os.environ.get('LCB_ICON_ALPHA', 'on'),
                          "iconCatalog": os.environ.get('LCB_ICON_CATALOG', 'complete'),
                          "attributeTemplateCache": os.environ.get('LCB_ATTRIBUTE_TEMPLATE_CACHE','1'),
                          "highresIconReview": os.environ.get('LCB_HIGHRES_ICON_REVIEW','1'),
                          "coreRingReview": os.environ.get('LCB_CORE_RING_REVIEW','off'),
                          "iconCorrelation": os.environ.get('LCB_ICON_CORRELATION','opencv'),
                          "sourceLabelReview": os.environ.get('LCB_SOURCE_LABEL_REVIEW','compact'),
                          "floorTitleMode": os.environ.get('LCB_FLOOR_TITLE','on'),
                          "gridSeedTies": os.environ.get('LCB_GRID_SEED_TIES','1'),
                          "partialMultiScale": os.environ.get('LCB_PARTIAL_MULTI_SCALE','0'),
                          "floorPartialScales": os.environ.get('LCB_FLOOR_PARTIAL_SCALES','1'),
                          "scaleExpansion": os.environ.get('LCB_SCALE_EXPANSION','needed'),
                          "constructionScoring": os.environ.get('LCB_CONSTRUCTION_SCORING','vector'),
                          "roadGeometry": os.environ.get('LCB_ROAD_GEOMETRY','split'),
                          "bossSemanticReview": os.environ.get('LCB_BOSS_SEMANTIC_REVIEW','1'),
                          "bossReviewScale": os.environ.get('LCB_BOSS_REVIEW_SCALE','80'),
                          "ocrSuffixReview": os.environ.get('LCB_OCR_SUFFIX_REVIEW','1'),
                          "seedCells": os.environ.get('LCB_SEED_CELLS','batch'),
                          "labelBand": os.environ.get('LCB_OCR_LABEL_BAND', '1'),
                          "widthSuffixGuess": os.environ.get('LCB_OCR_WIDTH_SUFFIX_GUESS', '0')},
        "metrics": metrics,
        "timing": {"meanMs": statistics.mean(timings) if timings else 0, "p50Ms": percentile(timings, .5), "p95Ms": percentile(timings, .95)},
        "pipelineTiming": {"meanMs": statistics.mean(x['pipelineMs'] for x in rows) if rows else 0,
                           "p50Ms": percentile([x['pipelineMs'] for x in rows], .5),
                           "p95Ms": percentile([x['pipelineMs'] for x in rows], .95)},
        "records": rows,
        "notes": [
            "Floor metrics compare OCR with construction-derived floor, not independent title gold; wonderland frames may conflict with outer-floor machine annotations.",
            "Inference receives only image bytes and shipped config; annotations are consulted only after native.process returns.",
            "Construction ids use the dataset's F<floor>-T<ordinal> ordering mapped to project floor-letter ids.",
            "Where templates.json is available, mapping is resolved by exact occupied-slot and edge topology; ordinal mapping is fallback only.",
            "Node labels and slots are scored only where an annotation record exists; empty slots are not counted as nodes.",
            "Micro P/R/F1 counts each wrong class as one FP and one FN; missing and extra slots also count.",
            "Public empty label alias: 空节点 and 林间空地 are the same class.",
        ],
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("bundle", type=Path)
    parser.add_argument("--datasets", default="reviewed-931", help="comma-separated manifest datasets")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument('--uniform', action='store_true')
    parser.add_argument('--input-mode', choices=['normalized', 'source'], default='normalized')
    parser.add_argument('--augmentation', choices=['none', 'letterbox', 'lowres', 'dim', 'occlusion'], default='none')
    parser.add_argument("--progress", type=int, default=25)
    parser.add_argument("--output", type=Path, default=ROOT.parent / "outputs" / "blackstream-reproduction-first-round.json")
    args = parser.parse_args()
    result = evaluate(args)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"scope": result["scope"], "sampleCount": result["sampleCount"], "metrics": result["metrics"], "timing": result["timing"]}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
