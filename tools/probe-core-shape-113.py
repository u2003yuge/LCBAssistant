"""Run fresh pixel inference, then score experimental source matches offline."""
import argparse
import importlib.util
import json
from pathlib import Path
import sys
import statistics

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native import node_attributes
from recognition.native.core_shape_probe import scan

spec = importlib.util.spec_from_file_location('evaluation', ROOT/'tools/evaluate-blackstream-reproduction.py')
evaluation = importlib.util.module_from_spec(spec)
spec.loader.exec_module(evaluation)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--limit', type=int, default=0)
    parser.add_argument('--experiment', choices=['shape', 'ring'], default='shape')
    parser.add_argument('--output', type=Path, default=ROOT.parent/'outputs/task113-core-shape-probe.json')
    args = parser.parse_args()
    scanner = scan
    if args.experiment == 'ring':
        from recognition.native.core_ring_probe import scan as scanner
    captures = []
    baseline = node_attributes.recognize_core

    def probe(image, centers, pitch):
        original = baseline(image, centers, pitch)
        variants, elapsed = scanner(image, centers, pitch)
        captures.append({'baseline': original, 'variants': variants, 'probeMs': elapsed})
        return original

    node_attributes.recognize_core = probe
    request = argparse.Namespace(bundle=ROOT.parent/'blackstream-map-reproduction-20260906/blackstream-map-reproduction-20260906',
                                 datasets='ideal-252', limit=args.limit, uniform=False,
                                 input_mode='source', augmentation='none', progress=25, output=args.output)
    report = evaluation.evaluate(request)
    rows = report['records']
    assert len(rows) == len(captures)
    metrics = {}
    for row, capture in zip(rows, captures):
        capture.update(recordId=row['recordId'], core=row.get('core'))
        core = row.get('core') or {}
        if not core.get('eligible'):
            continue
        for name, result in {'baseline': capture['baseline'], **capture['variants']}.items():
            key = core['kind']+'/'+name
            counter = metrics.setdefault(key, {'cases': 0, 'hits': 0, 'top1Hits': 0, 'rejected': 0})
            counter['cases'] += 1
            counter['hits'] += evaluation.slot_from_id(result.get('nodeId')) == core['truth']
            counter['top1Hits'] += evaluation.slot_from_id(result['candidates'][0]['nodeId']) == core['truth']
            counter['rejected'] += result.get('nodeId') is None
    times = [row['probeMs'] for row in captures]
    output = {'experiment': args.experiment, 'metrics': metrics, 'probeTiming': {'meanMs': statistics.mean(times),
              'p50Ms': evaluation.percentile(times,.5), 'p95Ms': evaluation.percentile(times,.95)},
              'sourceHashes': report['sourceHashes'], 'configHashes': report['configHashes'],
              'inference': 'fresh pixels and shipped artwork; labels read after inference; variants not production',
              'samples': captures}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(output, ensure_ascii=False, indent=2), encoding='utf8')
    print(json.dumps({k:v for k,v in output.items() if k != 'samples'},ensure_ascii=False,indent=2))


if __name__ == '__main__':
    main()
