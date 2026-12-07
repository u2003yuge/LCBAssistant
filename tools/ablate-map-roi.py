"""Compare crop expansion against registration on pixel-only construction inference."""
import argparse
import base64
import importlib.util
import json
import os
from pathlib import Path
import sys
import time

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native import paddleocr_recognizer as native
from recognition.native.canny_construction_recognizer import rank_constructions

spec = importlib.util.spec_from_file_location('reproduction_eval', ROOT/'tools/evaluate-blackstream-reproduction.py')
evaluation = importlib.util.module_from_spec(spec)
spec.loader.exec_module(evaluation)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--bundle', type=Path, default=ROOT.parent/'blackstream-map-reproduction-20260906/blackstream-map-reproduction-20260906')
    parser.add_argument('--limit', type=int, default=100)
    parser.add_argument('--output', type=Path, default=ROOT.parent/'outputs/task112-roi-ablation.json')
    args = parser.parse_args()
    catalog = json.loads((ROOT/'config/map-constructions.json').read_text(encoding='utf8'))['constructions']
    mapping = evaluation.build_template_map(args.bundle, catalog)
    dataset = list(evaluation.make_records(args.bundle, {'reviewed-931'}))
    indices = np.linspace(0, len(dataset)-1, min(args.limit, len(dataset)), dtype=int)
    rows = []
    for index in indices:
        record, annotations = dataset[index]
        image = native.decode_image(base64.b64encode((args.bundle/record['image']).read_bytes()).decode('ascii'))
        frame, _ = native.normalize_input_frame(image)
        results = {}
        for mode in ('legacy', 'expanded', 'adaptive'):
            os.environ['LCB_GRID_MODE'] = mode
            begin = time.perf_counter()
            prediction = rank_constructions(frame, catalog)
            results[mode] = {'top3': [r['id'] for r in prediction['candidates']],
                             'elapsedMs': (time.perf_counter()-begin)*1000}
        truth = evaluation.construction_id(annotations[record['recordId']]['template_assignment']['template_id'], mapping)
        rows.append({'recordId': record['recordId'], 'truth': truth, 'results': results})
    summary = {}
    for mode in ('legacy', 'expanded', 'adaptive'):
        values = [r['results'][mode]['elapsedMs'] for r in rows]
        hits = sum(r['results'][mode]['top3'][0] == r['truth'] for r in rows)
        summary[mode] = {'hits': hits, 'cases': len(rows), 'accuracy': hits/len(rows),
                         'meanMs': float(np.mean(values)), 'p50Ms': evaluation.percentile(values,.5),
                         'p95Ms': evaluation.percentile(values,.95)}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps({'summary': summary, 'records': rows}, indent=2), encoding='utf8')
    print(json.dumps(summary, indent=2))
