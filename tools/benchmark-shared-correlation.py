"""Reproducible synthetic correlation microbenchmark, not recognition accuracy."""
import argparse
import json
from pathlib import Path
import sys
import time

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from recognition.native.node_icon_verifier import templates
from recognition.native.shared_template_correlation import CorrelationWindows, template_terms


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--output',type=Path,default=ROOT.parent/'outputs/task113-shared-correlation.json')
    args=parser.parse_args()
    gray=np.random.default_rng(113).integers(0,256,(81,81),dtype=np.uint8)
    prepared=[row[2] for row in templates() if max(row[2].shape)<=81]
    terms=[template_terms(template) for template in prepared]
    records={name:[] for name in ('opencv','shared')}
    errors=[]
    for repeat in range(100):
        for name in (('opencv','shared') if repeat%2 else ('shared','opencv')):
            started=time.perf_counter()
            bank=CorrelationWindows(gray) if name=='shared' else None
            responses=[bank.match(template,t) if bank else cv2.matchTemplate(gray,template,cv2.TM_CCOEFF_NORMED)
                       for template,t in zip(prepared,terms)]
            records[name].append((time.perf_counter()-started)*1000)
            if repeat==0:
                errors.append(responses)
    stats={name:{'meanMs':float(np.mean(values)), 'p50Ms':float(np.median(values)),
                 'p95Ms':float(np.percentile(values,95))} for name,values in records.items()}
    report={'timings':stats,'templateCount':len(prepared),'iterations':100,'scope':'synthetic 81px ROI; no OCR/capture',
            'maxResponseDifference':max(float(np.max(np.abs(a-b))) for a,b in zip(*errors))}
    args.output.parent.mkdir(parents=True,exist_ok=True)
    args.output.write_text(json.dumps(report,indent=2),encoding='utf8')
    print(json.dumps(report,indent=2))


if __name__=='__main__':
    main()
