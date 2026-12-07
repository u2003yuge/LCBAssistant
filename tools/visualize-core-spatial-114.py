"""Render held-out experiment evidence; this tool never makes predictions."""
import argparse
import html
import json
from pathlib import Path
import sys

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native.frame_geometry import normalize_capture


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('report', type=Path)
    parser.add_argument('--output', type=Path, default=ROOT.parent/'outputs/task114-core-spatial-visuals')
    parser.add_argument('--method', default='routed-manhattan')
    args = parser.parse_args()
    bundle = ROOT.parent/'blackstream-map-reproduction-20260906/blackstream-map-reproduction-20260906'
    manifest = json.loads((bundle/'dataset-manifest.json').read_text(encoding='utf8'))
    paths = {r['recordId']: bundle/r['image'] for r in manifest['records'] if r['dataset'] == 'ideal-252'}
    report = json.loads(args.report.read_text(encoding='utf8'))
    args.output.mkdir(parents=True, exist_ok=True)
    links = []
    for sample in report['samples']:
        frame, _ = normalize_capture(cv2.imdecode(np.fromfile(paths[sample['recordId']], np.uint8), cv2.IMREAD_COLOR))
        value = sample['variants'][args.method]
        scores = {v['nodeId']: v['score'] for v in value['ranking']}
        top1, confirmed = value['top1'], value['nodeId']
        for ident, (x, y, w, h) in sample['boxes'].items():
            color = (60, 210, 60) if ident == confirmed else (0, 160, 255) if ident == top1 else (180, 160, 80)
            cv2.rectangle(frame, (round(x), round(y)), (round(x+w), round(y+h)), color,
                          3 if ident == top1 else 1)
            cv2.putText(frame, f'{ident[5:]} {scores[ident]:.2f}', (round(x), round(y+h)),
                        cv2.FONT_HERSHEY_SIMPLEX, .36, color, 1, cv2.LINE_AA)
        cv2.rectangle(frame, (0, 0), (1280, 23), (0, 0, 0), -1)
        cv2.putText(frame, f'{args.method}: {value["status"]}, margin {value["margin"]:.3f}; orange=top1 green=accepted',
                    (5, 16), cv2.FONT_HERSHEY_SIMPLEX, .45, (255, 255, 255), 1, cv2.LINE_AA)
        folder = args.output/sample['recordId']
        folder.mkdir(exist_ok=True)
        cv2.imencode('.png', frame)[1].tofile(folder/'features-prediction.png')
        links.append(f'<li><a href="{html.escape(folder.name)}/features-prediction.png">{html.escape(folder.name)}</a>'
                     f' {html.escape(value["status"])}</li>')
    (args.output/'index.html').write_text('<!doctype html><meta charset="utf-8"><title>Core pixel evidence</title>'
                                         '<p>Actual feature crops and held-out predictions. No gold overlay.</p><ul>'
                                         + ''.join(links)+'</ul>', encoding='utf8')
    print(f'Rendered {len(links)} images to {args.output}')


if __name__ == '__main__':
    main()
