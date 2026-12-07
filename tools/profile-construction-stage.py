"""Warm pixel-only construction profiling; filenames only locate input bytes."""
import argparse
import base64
import cProfile
from contextlib import contextmanager
import json
import os
from pathlib import Path
import pstats
import statistics
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from recognition.native import paddleocr_recognizer as native
from recognition.native.frame_geometry import normalize_capture
from recognition.native.canny_construction_recognizer import rank_constructions
from recognition.native.floor_title_recognizer import recognize_floor_title


@contextmanager
def construction_mode(mode):
    settings = {'LCB_ROAD_GEOMETRY': mode[0], 'LCB_SEED_CELLS': mode[1]}
    previous = {key: os.environ.get(key) for key in settings}
    os.environ.update(settings)
    try:
        yield
    finally:
        for key, value in previous.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


def timing_summary(times):
    return {'meanMs':statistics.mean(times), 'p50Ms':statistics.median(times),
            'p95Ms':sorted(times)[min(len(times)-1,round((len(times)-1)*.95))],
            'samplesMs':times}


def ablations(frame, catalog, hint, repeats):
    modes = [('reference', 'reference'), ('split', 'reference'), ('split', 'batch')]
    samples = {mode: [] for mode in modes}
    expected = None
    for mode in modes:
        with construction_mode(mode):
            result = rank_constructions(frame, catalog, 3, hint)
        if expected is None:
            expected = result['candidates']
        if result['candidates'] != expected:
            raise AssertionError('Construction candidates changed during warm-up')
    for index in range(repeats):
        # Rotate order to avoid always measuring the candidate after the baseline.
        for mode in modes[index % 3:]+modes[:index % 3]:
            with construction_mode(mode):
                start = time.perf_counter()
                result = rank_constructions(frame, catalog, 3, hint)
                samples[mode].append((time.perf_counter()-start)*1000)
            if result['candidates'] != expected:
                raise AssertionError('Construction candidates changed during timing')
    return {'/'.join(mode):timing_summary(values) for mode,values in samples.items()}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('images',nargs='+',type=Path)
    parser.add_argument('--repeats',type=int,default=10)
    parser.add_argument('--compare',action='store_true')
    parser.add_argument('--output',type=Path,required=True)
    args = parser.parse_args()
    if args.repeats < 1:
        parser.error('--repeats must be positive')
    catalog = json.loads((ROOT/'config/map-constructions.json').read_text(encoding='utf8'))['constructions']
    rows = []
    for path in args.images:
        frame,_ = normalize_capture(native.decode_image(base64.b64encode(path.read_bytes()).decode('ascii'),full_resolution=True))
        title = recognize_floor_title(frame,native.recognize_crops_batch,native.tight_text_crop)
        hint = title.get('floor') if title.get('status')=='confirmed' else None
        rank_constructions(frame,catalog,3,hint)
        times = []
        for _ in range(args.repeats):
            start = time.perf_counter()
            result = rank_constructions(frame,catalog,3,hint)
            times.append((time.perf_counter()-start)*1000)
        profiler = cProfile.Profile()
        profiler.runcall(rank_constructions,frame,catalog,3,hint)
        functions = []
        for (filename,line,name),(primitive,calls,own,cumulative,_) in pstats.Stats(profiler).stats.items():
            functions.append({'function':name,'file':Path(filename).name,'line':line,
                              'calls':calls,'ownMs':own*1000,'cumulativeMs':cumulative*1000})
        functions.sort(key=lambda x:x['cumulativeMs'],reverse=True)
        row = {'source':str(path),'scope':'warm construction only, no OCR/capture/decoding time',
               'floorEvidence':title,'prediction':result['candidates'][0]['id'],
               'timing':timing_summary(times),
               'functions':functions[:45]}
        if args.compare:
            row['ablations'] = ablations(frame, catalog, hint, args.repeats)
        rows.append(row)
        print(json.dumps(row,ensure_ascii=False),flush=True)
    args.output.parent.mkdir(parents=True,exist_ok=True)
    args.output.write_text(json.dumps(rows,ensure_ascii=False,indent=2),encoding='utf8')


if __name__=='__main__':
    main()
