"""Show the exact opaque/radial support used by node attribute matching."""
import argparse
from pathlib import Path
import sys
import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from recognition.native.node_attributes import artwork


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--output',type=Path,default=ROOT.parent/'outputs/task113-alpha-templates')
    args = parser.parse_args()
    args.output.mkdir(parents=True,exist_ok=True)
    for name in ('icon_hide_battle.png','icon_hide_invisible$0.png'):
        image = artwork('nodes/node_color/'+name)
        size = image.shape[0]
        alpha = image[:,:,3].astype(np.float32)/255
        yy,xx = np.ogrid[:size,:size]
        weight = np.where((alpha>=.55)&((xx-size/2)**2+(yy-size/2)**2<=(size*.42)**2),alpha,0)
        composed = (image[:,:,:3]*alpha[:,:,None]+32*(1-alpha[:,:,None])).astype(np.uint8)
        mask = cv2.cvtColor((weight*255).astype(np.uint8),cv2.COLOR_GRAY2BGR)
        core = np.where(weight[:,:,None]>0,image[:,:,:3],32).astype(np.uint8)
        canvas = np.full((size+32,size*3,3),32,np.uint8)
        for index,(title,panel) in enumerate(zip(('RGBA over gray','ZNCC alpha weights','Included RGB'),(composed,mask,core))):
            canvas[32:,index*size:(index+1)*size]=panel
            cv2.putText(canvas,title,(index*size+5,22),cv2.FONT_HERSHEY_SIMPLEX,.55,(255,255,255),1,cv2.LINE_AA)
        cv2.imencode('.png',canvas)[1].tofile(args.output/name)
