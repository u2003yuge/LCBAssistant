"""Same-frame BOSS review scale ablation; no sample labels enter inference."""
import argparse
import base64
import json
import os
from pathlib import Path
import re
import statistics
import sys
import time

import cv2

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native import paddleocr_recognizer as native
from recognition.native.boss_semantic_review import review_boss_semantics
from recognition.native.frame_geometry import normalize_capture


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('images',type=Path,nargs='+')
    parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--repeats',type=int,default=5)
    args = parser.parse_args()
    if args.repeats < 1:
        parser.error('--repeats must be positive')
    os.environ['LCB_BOSS_SEMANTIC_REVIEW'] = '0'
    os.environ['LCB_BOSS_REVIEW_SCALE'] = 'native'
    catalog = json.loads((ROOT/'config/map-constructions.json').read_text(encoding='utf8'))['constructions']
    lexicon = [i['displayName'] for i in json.loads((ROOT/'config/node-recognition.json').read_text(encoding='utf8'))['templates']]
    rows = []
    for path in args.images:
        encoded = base64.b64encode(path.read_bytes()).decode('ascii')
        image,_ = normalize_capture(native.decode_image(encoded,full_resolution=True))
        result = native.process({'imageDataUrl':encoded,'normalizeFrame':True,
                                 'recognizeConstruction':True,'autoNodeSemantics':True,
                                 'constructionCatalog':catalog,'nodeLexicon':lexicon})
        seed = result['constructionRanking']['candidates'][0]['gridSeed']
        for item in result['results']:
            evidence = item.get('iconEvidence',{})
            if evidence.get('status') != 'ambiguous' or not any(
                    '险路恶敌' in c['labels'] for c in evidence.get('candidates',[])):
                continue
            row, column = map(int,re.fullmatch(r'node:r(\d+)c(\d+)',item['id']).groups())
            center = (seed[0]+(column-1)*seed[2],seed[1]+(row-1)*seed[3])
            pitch = min(seed[2:])
            for target in (None, 128., 101., 80.):
                times = []
                for _ in range(args.repeats+1):
                    start = time.perf_counter()
                    scale = min(1.,target/pitch) if target else 1.
                    view = (image if scale==1. else cv2.resize(image,None,fx=scale,fy=scale,
                                                              interpolation=cv2.INTER_AREA))
                    observed = review_boss_semantics(view,tuple(x*scale for x in center),pitch*scale,evidence)
                    times.append((time.perf_counter()-start)*1000)
                rows.append({'image':str(path),'nodeId':item['id'],'targetPitch':target,
                             'meanMs':statistics.mean(times[1:]),'evidence':observed})
                print(json.dumps({k:v for k,v in rows[-1].items() if k!='evidence'},ensure_ascii=False),flush=True)
    args.output.parent.mkdir(parents=True,exist_ok=True)
    args.output.write_text(json.dumps(rows,ensure_ascii=False,indent=2),encoding='utf8')


if __name__=='__main__':
    main()
