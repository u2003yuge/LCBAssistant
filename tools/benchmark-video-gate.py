"""Synthetic moving-patch scheduling benchmark, NOT live capture FPS."""
import argparse
import base64
import json
from pathlib import Path
import sys
import time

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from recognition.native import paddleocr_recognizer as native
from recognition.native.video_frame_gate import VideoFrameGate

if __name__ == '__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('image',type=Path)
    parser.add_argument('--output',type=Path,default=ROOT.parent/'outputs/task113-video-gate.json')
    args=parser.parse_args()
    image,_=native.normalize_input_frame(native.decode_image(base64.b64encode(args.image.read_bytes()).decode('ascii')))
    gate=VideoFrameGate()
    rows=[]
    for i in range(300):
        frame=image.copy()
        cv2.rectangle(frame,(250+i%200,300),(270+i%200,330),(250,200,30),-1)
        if i>=150:
            frame=cv2.warpAffine(frame,np.float32([[1,0,24],[0,1,0]]),(1280,720))
        start=time.perf_counter();decision=gate.inspect(frame,i/30)
        rows.append({'frame':i,'elapsedMs':(time.perf_counter()-start)*1000,**decision})
    timings=np.array([r['elapsedMs'] for r in rows])
    result={'scope':'synthetic video gate ONLY; no OCR/capture/render; no recognition FPS claim',
            'meanMs':float(timings.mean()),'p50Ms':float(np.percentile(timings,50)),
            'p95Ms':float(np.percentile(timings,95)),
            'fullFrames':sum(r['mode']=='full' for r in rows),
            'translationRefresh':rows[150]['mode']=='full','records':rows}
    args.output.parent.mkdir(parents=True,exist_ok=True)
    args.output.write_text(json.dumps(result,indent=2),encoding='utf8')
    print(json.dumps({k:v for k,v in result.items() if k!='records'},indent=2))
