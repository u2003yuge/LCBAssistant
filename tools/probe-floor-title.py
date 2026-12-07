"""Pixel-only title pilot; filenames are output identifiers, never inference inputs."""
import argparse
import base64
import json
from pathlib import Path
import sys
import time
import cv2

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from recognition.native import paddleocr_recognizer as native
from recognition.native.frame_geometry import normalize_capture
from recognition.native.floor_title_recognizer import recognize_floor_title

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('images',type=Path,nargs='+')
    parser.add_argument('--output',type=Path,required=True)
    args = parser.parse_args()
    rows = []
    args.output.mkdir(parents=True,exist_ok=True)
    for index,path in enumerate(args.images):
        source = native.decode_image(base64.b64encode(path.read_bytes()).decode('ascii'),True)
        image,transform = normalize_capture(source)
        start = time.perf_counter()
        result = recognize_floor_title(image,native.recognize_crops_batch,native.tight_text_crop,transform['contentRoi'])
        result['elapsedMs'] = (time.perf_counter()-start)*1000
        x,y,w,h = result['roi']
        cv2.imencode('.png',image[y:y+h,x:x+w])[1].tofile(args.output/f'{index:03}-title.png')
        rows.append({'image':path.name,**result})
        print(json.dumps(rows[-1],ensure_ascii=False),flush=True)
    (args.output/'results.json').write_text(json.dumps(rows,ensure_ascii=False,indent=2),encoding='utf8')
