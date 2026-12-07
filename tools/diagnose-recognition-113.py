"""Pixel-only local/hard diagnostics and optional stage profiling."""
import argparse
import base64
import cProfile
import importlib.util
import json
from pathlib import Path
import sys

import cv2

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native import paddleocr_recognizer as native
from recognition.native.frame_geometry import normalize_capture

spec = importlib.util.spec_from_file_location('visualize', ROOT/'tools/visualize-blackstream-reproduction-failures.py')
viz = importlib.util.module_from_spec(spec)
spec.loader.exec_module(viz)
eval_spec = importlib.util.spec_from_file_location('reproduction_eval', ROOT/'tools/evaluate-blackstream-reproduction.py')
evaluation = importlib.util.module_from_spec(eval_spec)
eval_spec.loader.exec_module(evaluation)


def overlay_label_review(source, result, destination):
    """Draw source-space probes on source pixels, without another grid estimate."""
    probe_count = sum(len((item.get('labelBandReview') or {}).get('observations', []))
                      for item in result.get('results', []))
    if not probe_count:
        return
    original = viz.to_pil(source)
    canvas = viz.Image.new('RGBA',(original.width+580,max(original.height,probe_count*24+30)),(14,18,24,255))
    canvas.paste(original,(0,0))
    draw = viz.ImageDraw.Draw(canvas, 'RGBA')
    count = 0
    for item in result.get('results', []):
        review = item.get('labelBandReview') or {}
        for probe in review.get('observations', []):
            x0,y0,x1,y1 = probe['sourceBounds']
            color = (80,245,130) if review.get('accepted') and probe['exact']==item['text'] else (255,190,70)
            draw.rectangle((x0,y0,x1-1,y1-1),outline=color,width=2)
            count += 1
            viz.draw_text(draw,(x0,y0),str(count),color)
            caption = f"{count}. {item['id']} {probe['view']}: {probe['raw'] or 'unknown'} {probe['confidence']:.2f}"
            viz.draw_text(draw,(original.width+12,12+(count-1)*24),caption,color)
    if count:
        canvas.convert('RGB').save(destination)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('images', nargs='+', type=Path)
    parser.add_argument('--output', type=Path, default=ROOT.parent/'outputs/task113-diagnostics')
    parser.add_argument('--profile', action='store_true')
    parser.add_argument('--core', action='store_true')
    parser.add_argument('--input-mode', choices=['normalized','source'], default='normalized')
    parser.add_argument('--augmentation', choices=['none','letterbox','lowres','dim','occlusion'],default='none')
    args = parser.parse_args()
    catalog = json.loads((ROOT/'config/map-constructions.json').read_text(encoding='utf8'))['constructions']
    lexicon = [x['displayName'] for x in json.loads((ROOT/'config/node-recognition.json').read_text(encoding='utf8'))['templates']]
    paths = []
    for path in args.images:
        paths.extend(sorted(x for x in path.rglob('*') if x.suffix.lower() in {'.png','.jpg','.jpeg'}) if path.is_dir() else [path])
    summary = []
    for index, path in enumerate(paths):
        original_encoded = base64.b64encode(path.read_bytes()).decode('ascii')
        source = native.decode_image(original_encoded, full_resolution=args.input_mode == 'source')
        if args.augmentation != 'none':
            source = evaluation.augment_frame(source,args.augmentation)
            original_encoded = base64.b64encode(cv2.imencode('.png',source)[1]).decode('ascii')
        frame, transform = normalize_capture(source)
        _, encoded = cv2.imencode('.png', frame)
        request = {'imageDataUrl': base64.b64encode(encoded).decode('ascii'), 'normalizeFrame': False,
                   'recognizeConstruction': True, 'autoNodeSemantics': True,
                   'constructionCatalog': catalog, 'nodeLexicon': lexicon, 'recognizeCore': args.core,
                   'diagnosticNodeBoxes': True}
        if args.input_mode == 'source':
            request.update(imageDataUrl=original_encoded, normalizeFrame=True)
        profiler = cProfile.Profile()
        if args.profile:
            profiler.enable()
        result = native.process(request)
        if args.profile:
            profiler.disable()
            profiler.print_stats(sort='cumtime')
        folder = args.output/f'{index:03}-{path.stem}'
        folder.mkdir(parents=True, exist_ok=True)
        cv2.imencode('.png', frame)[1].tofile(folder/'normalized.png')
        viz.overlay_recognition(frame, result, folder/'canny-predictions.png')
        viz.overlay_registration(frame, result, folder/'registration.png')
        roi = result['constructionRanking']['searchRoi']
        cv2.imencode('.png', viz.cny_image(frame, roi))[1].tofile(folder/'canny.png')
        viz.export_canny_crops(frame, result, folder/'crops')
        overlay_label_review(source, result, folder/'source-label-review.png')
        source_folder = folder/'source-primary-crops'
        for item in result.get('results', []):
            for index, probe in enumerate((item.get('labelBandReview') or {}).get('observations', [])):
                x0,y0,x1,y1 = probe['sourceBounds']
                probe_folder = folder/'label-review-crops'
                probe_folder.mkdir(exist_ok=True)
                cv2.imencode('.png',source[y0:y1,x0:x1])[1].tofile(
                    probe_folder/(str(item['id']).removeprefix('node:')+f'-{index}.png'))
            bounds = item.get('sourceTextBounds')
            if not bounds or not (item.get('textEvidence') or {}).get('hasText'):
                continue
            x0,y0,x1,y1 = bounds
            source_folder.mkdir(exist_ok=True)
            cv2.imencode('.png',source[y0:y1,x0:x1])[1].tofile(
                source_folder/(str(item['id']).removeprefix('node:')+'.png'))
        (folder/'result.json').write_text(json.dumps({'transform': transform, **result}, ensure_ascii=False, indent=2), encoding='utf8')
        summary.append({'image': str(path.resolve().relative_to(ROOT.parent)), 'folder': folder.name,
                        'augmentation': args.augmentation,
                        'prediction': result['autoConstructionId'], 'timings': result['timings'],
                        'core': result['coreDetection'], 'bosses': result['bosses'], 'scored': False})
        print(path.name, result['autoConstructionId'], result['timings'], flush=True)
    (args.output/'summary.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf8')
    links = ''.join(f'<li><a href="{x["folder"]}/canny-predictions.png">{x["folder"]}: {x["prediction"]}</a>'
                    + (f' | <a href="{x["folder"]}/source-label-review.png">Source label probes</a>'
                       if (args.output/x['folder']/'source-label-review.png').exists() else '')
                    + '</li>' for x in summary)
    (args.output/'index.html').write_text(f'<!doctype html><meta charset="utf-8"><title>Task113</title><ul>{links}</ul>', encoding='utf8')


if __name__ == '__main__':
    main()
