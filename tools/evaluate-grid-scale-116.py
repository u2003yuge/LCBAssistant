"""Paired scale-relative geometry regression, with explicit ablation settings."""
import argparse
import importlib.util
import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('evaluation', ROOT/'tools/evaluate-blackstream-reproduction.py')
evaluation = importlib.util.module_from_spec(spec)
spec.loader.exec_module(evaluation)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, default=ROOT.parent/'outputs/task116-grid')
    parser.add_argument('--limit', type=int, default=100)
    args = parser.parse_args()
    manifest = json.loads((ROOT.parent/'blackstream-map-reproduction-20260906/blackstream-map-reproduction-20260906/dataset-manifest.json').read_text(encoding='utf8'))
    names = sorted({r['dataset'] for r in manifest['records']})
    complex_set = next(n for n in names if 'complex' in n)
    suites = [('reviewed', 'reviewed-931', 'none', args.limit),
              ('complex', complex_set, 'none', args.limit),
              ('lowres', 'reviewed-931', 'lowres', min(50, args.limit)),
              ('letterbox', 'reviewed-931', 'letterbox', min(50, args.limit)),
              ('occlusion', 'reviewed-931', 'occlusion', min(50, args.limit))]
    summaries = {}
    for name, dataset, augmentation, limit in suites:
        reports = {}
        for mode in ('legacy', 'relative'):
            os.environ['LCB_GRID_METRICS'] = mode
            print(f'{name}: {mode}', flush=True)
            request = argparse.Namespace(bundle=ROOT.parent/'blackstream-map-reproduction-20260906/blackstream-map-reproduction-20260906',
                                         datasets=dataset, limit=limit, uniform=True, input_mode='source',
                                         augmentation=augmentation, progress=25)
            report = evaluation.evaluate(request)
            report['gridMetrics'] = mode
            path = args.output.with_name(args.output.name+f'-{name}-{mode}.json')
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf8')
            reports[mode] = report
        summaries[name] = {mode: {'metrics': r['metrics'], 'timing': r['timing']} for mode, r in reports.items()}
        summaries[name]['paired'] = {'recovered': 0, 'regressed': 0}
        for before, after in zip(reports['legacy']['records'], reports['relative']['records']):
            assert before['recordId'] == after['recordId']
            summaries[name]['paired']['recovered'] += not before['constructionCorrect'] and bool(after['constructionCorrect'])
            summaries[name]['paired']['regressed'] += bool(before['constructionCorrect']) and not after['constructionCorrect']
        args.output.with_suffix('.json').write_text(json.dumps(summaries, ensure_ascii=False, indent=2), encoding='utf8')
        print(json.dumps({name: summaries[name]}, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
