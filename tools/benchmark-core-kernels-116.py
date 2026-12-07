"""Measure core kernels on freshly decoded captures without annotations."""
import argparse
import json
from pathlib import Path
import sys
import time

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native.canny_construction_recognizer import rank_constructions
from recognition.native.frame_geometry import normalize_capture
from recognition.native.core_scale_evidence import rank_core


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--limit', type=int, default=12)
    args = parser.parse_args()
    bundle = ROOT.parent/'blackstream-map-reproduction-20260906/blackstream-map-reproduction-20260906'
    manifest = json.loads((bundle/'dataset-manifest.json').read_text(encoding='utf8'))
    records = [r for r in manifest['records'] if r['dataset'] == 'ideal-252']
    catalog = json.loads((ROOT/'config/map-constructions.json').read_text(encoding='utf8'))['constructions']
    outputs = []
    for record in records[::max(1, len(records)//args.limit)][:args.limit]:
        image, _ = normalize_capture(cv2.imdecode(np.fromfile(bundle/record['image'], np.uint8), cv2.IMREAD_COLOR))
        construction = rank_constructions(image, catalog)['candidates'][0]
        c = next(c for c in catalog if c['id'] == construction['id'])
        x, y, sx, sy = construction['gridSeed']
        centers = {f'node:r{n["row"]}c{n["column"]}': [x+(n['column']-1)*sx, y+(n['row']-1)*sy] for n in c['nodes']}
        variants = {}
        for atlas, workers in ((False, 1), (True, 1), (False, 4), (True, 4)):
            started = time.perf_counter()
            result = rank_core(image, centers, (sx+sy)/2, 0, workers=workers, atlas=atlas)
            variants[f'{atlas}-{workers}'] = {'ms': (time.perf_counter()-started)*1000, 'result': result}
        outputs.append({'recordId': record['recordId'], 'variants': variants})
    summary = {}
    for key in outputs[0]['variants']:
        times = [r['variants'][key]['ms'] for r in outputs]
        summary[key] = {'mean': float(np.mean(times)), 'p50': float(np.percentile(times, 50)),
                        'p95': float(np.percentile(times, 95))}
    (ROOT.parent/'outputs/task116-kernel-benchmark.json').write_text(json.dumps({'summary': summary, 'samples': outputs}, indent=2), encoding='utf8')
    print(json.dumps(summary, indent=2))


if __name__ == '__main__':
    main()
