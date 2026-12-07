"""Inspect same-frame OCR conflicts against independent MAA icon evidence."""
import argparse
import base64
import json
from pathlib import Path
import sys
import cv2

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from recognition.native import paddleocr_recognizer as native
from recognition.native.frame_geometry import normalize_capture
from recognition.native.node_icon_verifier import classify_icon
from recognition.native.node_attributes import match_artwork
from recognition.native.boss_semantic_review import SPRITES


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('images',nargs='+',type=Path)
    parser.add_argument('--output',required=True,type=Path)
    args = parser.parse_args()
    catalog = json.loads((ROOT/'config/map-constructions.json').read_text(encoding='utf8'))['constructions']
    lexicon = [i['displayName'] for i in json.loads((ROOT/'config/node-recognition.json').read_text(encoding='utf8'))['templates']]
    observations = []
    for path in args.images:
        encoded = base64.b64encode(path.read_bytes()).decode('ascii')
        image,_ = normalize_capture(native.decode_image(encoded,full_resolution=True))
        result = native.process({'imageDataUrl':encoded,'normalizeFrame':True,
                                 'recognizeConstruction':True,'autoNodeSemantics':True,
                                 'constructionCatalog':catalog,'nodeLexicon':lexicon})
        pitch = min(result['constructionRanking']['candidates'][0]['gridSeed'][2:])
        for item in result['results']:
            main, alternate = item.get('primary') or {},item.get('fallback') or {}
            if not (main.get('exact') and alternate.get('exact')):
                continue
            short, long = main.get('prediction',''),alternate.get('prediction','')
            if short==long or not (short.endswith(long) or long.endswith(short)):
                continue
            icon = classify_icon(image,result['nodeCenters'][item['id']],pitch)
            fine = classify_icon(image,result['nodeCenters'][item['id']],pitch,refine_scale=True)
            cx,cy = result['nodeCenters'][item['id']]
            x0,y0 = max(0,int(cx-pitch)),max(0,int(cy-pitch))
            crop = image[y0:min(image.shape[0],int(cy+pitch)),x0:min(image.shape[1],int(cx+pitch))]
            gray = cv2.cvtColor(crop,cv2.COLOR_BGR2GRAY)
            alpha = []
            for candidate in icon.get('candidates',[]):
                filename = SPRITES.get(candidate['template'])
                if filename:
                    match = match_artwork(gray,'nodes/node_color/'+filename,pitch,(cx-x0,cy-y0),
                                          (.65,.8,.95,1.1,1.25,1.4))
                    alpha.append({'labels':candidate['labels'],**match})
            observation = {'image':str(path),'nodeId':item['id'],'selected':item['text'],
                           'primary':main,'fallback':alternate,'icon':icon,'alpha':alpha,'fineIcon':fine}
            observations.append(observation)
            print(json.dumps(observation,ensure_ascii=False),flush=True)
    args.output.parent.mkdir(parents=True,exist_ok=True)
    args.output.write_text(json.dumps(observations,ensure_ascii=False,indent=2),encoding='utf8')


if __name__=='__main__':
    main()
