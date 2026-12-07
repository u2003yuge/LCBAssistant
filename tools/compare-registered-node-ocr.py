"""Compare models on identical pixel-located crops; annotations score only."""
import argparse
import base64
import importlib.util
import json
import statistics
import sys
import time
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native import paddleocr_recognizer as native

spec = importlib.util.spec_from_file_location('reproduction_eval', ROOT/'tools/evaluate-blackstream-reproduction.py')
evaluation = importlib.util.module_from_spec(spec)
spec.loader.exec_module(evaluation)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--bundle', type=Path, default=ROOT.parent/'blackstream-map-reproduction-20260906/blackstream-map-reproduction-20260906')
    parser.add_argument('--model', type=Path, default=ROOT.parent/'reference-models/rapidocr/ch_PP-OCRv5_rec_mobile.onnx')
    parser.add_argument('--limit', type=int, default=40)
    parser.add_argument('--output', type=Path, default=ROOT.parent/'outputs/task112-ocr-comparison.json')
    args = parser.parse_args()
    session = native.create_session(args.model)
    keys = session.get_modelmeta().custom_metadata_map['character'].splitlines()+[' ']
    catalog = json.loads((ROOT/'config/map-constructions.json').read_text(encoding='utf8'))['constructions']
    lexicon = sorted({x['displayName'] for x in json.loads((ROOT/'config/node-recognition.json').read_text(encoding='utf8'))['templates']})
    dataset = list(evaluation.make_records(args.bundle, {'reviewed-931'}))
    indices = np.linspace(0, len(dataset)-1, min(args.limit, len(dataset)), dtype=int)
    methods = {k: {'hits': 0, 'expected': 0, 'predicted': 0, 'textHits': 0, 'textExpected': 0, 'times': []}
               for k in ['production', 'maa-v3-96', 'v5-mobile-96', 'v5-mobile-320']}
    records = []
    for number, index in enumerate(indices):
        record, annotations = dataset[index]
        source = native.decode_image(base64.b64encode((args.bundle/record['image']).read_bytes()).decode('ascii'))
        frame, _ = native.normalize_input_frame(source)
        ok, encoded = cv2.imencode('.png', frame)
        if not ok:
            raise ValueError('encode failed')
        result = native.process({'imageDataUrl': base64.b64encode(encoded).decode('ascii'),
                                 'recognizeConstruction': True, 'autoNodeSemantics': True,
                                 'constructionCatalog': catalog, 'nodeLexicon': lexicon})
        items = [r for r in result['results'] if r['id'].startswith('node:')]
        crops, owners = [], []
        for i, item in enumerate(items):
            evidence = item.get('textEvidence') or {}
            if not evidence.get('hasText'):
                continue
            crop = native.crop_region(frame, item)
            bounds = evidence.get('tightBounds')
            if bounds:
                x0, y0, x1, y1 = bounds
                crop = crop[y0:y1, x0:x1]
            crops.append(crop)
            owners.append(i)
        outputs = {'production': (result, result['timings']['nodeOcrMs'])}
        for method, width in [('maa-v3-96', 96), ('v5-mobile-96', 96), ('v5-mobile-320', 320)]:
            begin = time.perf_counter()
            if method.startswith('maa'):
                decoded = native.recognize_crops_batch(crops, width)
            elif crops:
                tensor = native.preprocess_rec_batch(crops, width)
                logits = session.run(None, {session.get_inputs()[0].name: tensor})[0]
                if logits.shape[-1] != len(keys)+1:
                    raise ValueError('model character dictionary mismatch')
                decoded = [native.ctc_greedy_decode(row, keys=keys) for row in logits]
            else:
                decoded = []
            predictions = [{'id': r['id'], 'text': '空节点'} for r in items]
            for owner, (text, confidence) in zip(owners, decoded):
                predictions[owner]['text'] = native.resolve_node_text(text, confidence, lexicon)['prediction']
            outputs[method] = ({'results': predictions}, (time.perf_counter()-begin)*1000)
        # All model predictions are final before labels are consulted.
        annotation = annotations[record['recordId']]
        row = {'recordId': record['recordId'], 'methods': {}}
        for method, (prediction, ms) in outputs.items():
            score = evaluation.score_nodes(annotation, prediction)
            total = methods[method]
            for name in ('hits', 'expected', 'predicted'):
                total[name] += score[name]
            total['times'].append(ms)
            pred = evaluation.prediction_by_slot(prediction)
            for node in annotation['nodes']:
                label = evaluation.canonical_label(node['type']['label_zh'])
                if label == '林间空地':
                    continue
                slot = (node['slot'][1], node['slot'][0])
                total['textExpected'] += 1
                total['textHits'] += pred.get(slot) == label
            row['methods'][method] = {'hits': score['hits'], 'expected': score['expected'], 'ocrMs': ms}
        records.append(row)
        print(f'OCR comparison {number+1}/{len(indices)}', flush=True)
    for value in methods.values():
        value['accuracy'] = value['hits']/max(1, value['expected'])
        value['f1'] = 2*value['hits']/max(1, value['expected']+value['predicted'])
        value['nonEmptyAccuracy'] = value['textHits']/max(1, value['textExpected'])
        times = value.pop('times')
        value['meanOcrMs'] = statistics.mean(times)
        value['p50OcrMs'] = evaluation.percentile(times, .5)
        value['p95OcrMs'] = evaluation.percentile(times, .95)
    payload = {'sampleCount': len(records), 'selection': 'equally spaced manifest indices; no truth-based selection',
               'model': args.model.name, 'methods': methods, 'records': records,
               'notes': ['Raw model comparison uses the same Canny-tight original-colour crops.',
                         'OCR timing excludes localization, decode and normalization; production includes fallbacks.',
                         'Labels are scoring-only. These frames form a development comparison, not a held-out test.']}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding='utf8')
    print(json.dumps(methods, indent=2))


if __name__ == '__main__':
    main()
