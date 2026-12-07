"""Post-inference node/text boxes, observed filter scores and edge hypotheses."""
import argparse
import base64
import importlib.util
import json
from pathlib import Path
import sys

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native.frame_geometry import normalize_capture
from recognition.native.domain_boundary_evidence import extract_boundary

spec = importlib.util.spec_from_file_location('viz', ROOT/'tools/visualize-blackstream-reproduction-failures.py')
viz = importlib.util.module_from_spec(spec)
spec.loader.exec_module(viz)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('report', type=Path)
    parser.add_argument('--output', type=Path, default=ROOT.parent/'outputs/task115-domain-visuals')
    args = parser.parse_args()
    bundle = ROOT.parent/'blackstream-map-reproduction-20260906/blackstream-map-reproduction-20260906'
    manifest = json.loads((bundle/'dataset-manifest.json').read_text(encoding='utf8'))
    paths = {r['recordId']: bundle/r['image'] for r in manifest['records'] if r['dataset'] == 'ideal-252'}
    report = json.loads(args.report.read_text(encoding='utf8'))
    links = []
    catalog = json.loads((ROOT/'config/map-constructions.json').read_text(encoding='utf8'))['constructions']
    lexicon = [x['displayName'] for x in json.loads((ROOT/'config/node-recognition.json').read_text(encoding='utf8'))['templates']]
    for sample in report['samples']:
        source_bytes = paths[sample['recordId']].read_bytes()
        frame, _ = normalize_capture(cv2.imdecode(np.frombuffer(source_bytes, np.uint8), cv2.IMREAD_COLOR))
        folder = args.output/sample['recordId']
        folder.mkdir(parents=True, exist_ok=True)
        # Ideal evaluation deliberately skips node semantics. Run real OCR for
        # this diagnostic, never substitute annotation text or an empty overlay.
        result = viz.native.process({'imageDataUrl': base64.b64encode(source_bytes).decode('ascii'),
                                    'normalizeFrame': True, 'recognizeConstruction': True,
                                    'autoNodeSemantics': True, 'constructionCatalog': catalog,
                                    'nodeLexicon': lexicon, 'diagnosticNodeBoxes': True})
        viz.overlay_recognition(frame, result, folder/'node-text-boxes.png')
        (folder/'recognition.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf8')
        boundary = extract_boundary(frame, sample['centers'], sample['pitch'])
        cv2.imencode('.png', boundary['edges'])[1].tofile(folder/'boundary-canny.png')
        canvas = viz.to_pil(frame)
        draw = viz.ImageDraw.Draw(canvas, 'RGBA')
        affected = {ident for ident, score in sample['domainScores'].items() if score > 0}
        for ident, (cx, cy) in sample['centers'].items():
            score = sample['domainScores'].get(ident)
            if score is None:
                continue
            color = (255, 160, 40) if ident in affected else (70, 170, 240)
            radius = max(5, sample['pitch']*.13)
            draw.ellipse((cx-radius, cy-radius, cx+radius, cy+radius), outline=color, width=3)
            viz.draw_text(draw, (cx, cy+radius+2), f'{ident[5:]} {score:.2f}', color, 'ma')
        candidate = boundary.get('bestCandidate')
        if candidate:
            polygon = [tuple(point) for point in candidate['polygon']]
            draw.line(polygon+[polygon[0]], fill=(255, 90, 180, 230), width=3)
            core_id = candidate.get('nodeId')
            core_center = sample['centers'].get(core_id)
            if core_center:
                viz.draw_text(draw, (core_center[0], core_center[1]-sample['pitch']*.62),
                              f'边界候选核心 {core_id[5:]} r={candidate["radius"]} score={candidate["score"]:.2f}',
                              (255, 110, 190), 'ma')
        viz.draw_text(draw, (10, 12), '橙圈=外观预测受影响; 蓝圈=预测域外; 粉线=边界假设(未确认，不决定橙圈)', (255, 255, 255))
        canvas.convert('RGB').save(folder/'domain-observations.png')
        (folder/'domain-evidence.json').write_text(json.dumps({
            'status': 'experimental-unconfirmed', 'domainScores': sample['domainScores'],
            'appearanceAffectedNodeIds': sorted(affected),
            'boundaryHypothesis': {k: v for k, v in boundary.items() if k != 'edges'},
            'coordinateSpace': 'normalized-frame',
            'scope': 'held-out capture-group appearance scores; not a deployed model'},
            ensure_ascii=False, indent=2), encoding='utf8')
        links.append(f'<li>{folder.name}: <a href="{folder.name}/node-text-boxes.png">节点/文字框</a> '
                     f'<a href="{folder.name}/domain-observations.png">影响域与候选边界</a> '
                     f'<a href="{folder.name}/boundary-canny.png">实际边缘像素</a></li>')
        if len(links) % 25 == 0:
            print(f'Rendered {len(links)}/{len(report["samples"])}', flush=True)
    (args.output/'index.html').write_text('<!doctype html><meta charset="utf-8"><title>Domain evidence</title>'
                                         '<ul>'+''.join(links)+'</ul>', encoding='utf8')
    print(f'Rendered {len(links)} cases')


if __name__ == '__main__':
    main()
