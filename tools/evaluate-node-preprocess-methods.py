"""Offline ablation for node semantics after Canny/fixed-grid localization.

Inference uses only pixels and project templates. Annotation markdown is read
after all node predictions, only for diagnostics. This script is deliberately
separate from the production recognizer.
"""
from __future__ import annotations
import argparse, json, re, time
from pathlib import Path
import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
MAP_ROI = (79, 95, 1022, 504)
SEEDS = {"3x5": (438.0,242.0,101.0,101.0), "4x5": (438.0,194.0,101.0,101.0), "5x6": (387.0,145.0,101.0,100.0), "5x7": (337.5,144.0,100.75,101.0), "5x8": (286.75,145.0,100.75,99.5), "5x9": (236.0,145.0,100.75,100.0), "5x10": (121.0,141.0,100.75,100.25)}
LABELS = {
    "icon_incident.png":"不期而遇", "icon_battle_normal$0.png":"作战", "icon_battle_elite$0.png":"紧急作战",
    "icon_battle_mid_boss_shdbjg.png":"险路恶敌", "icon_battle_mid_boss_shsgzd.png":"险路恶敌", "icon_battle_mid_boss_shwksc$0.png":"险路恶敌",
    "icon_shop$0.png":"诡意行商", "icon_rest.png":"安全的角落", "icon_light.png":"羽瞰点", "icon_wish.png":"得偿所愿",
    "icon_portal.png":"误入奇境", "icon_employ.png":"应急助力", "icon_battle_savage$0.png":"“居民”据点", "icon_expedition$0.png":"先行一步",
    "icon_scrap_shop.png":"秘境行商", "icon_door$0.png":"曲折密道", "icon_hide_battle.png":"未知的凶戾", "icon_hide_invisible$0.png":"未知的诡秘", "icon_empty$0.png":"空节点",
    "icon_story.png":"失与得", "icon_final.png":"终点", "icon_duel$0.png":"争锋相对", "icon_evacuate.png":"撤离"
}

def decode(path, flags=cv2.IMREAD_UNCHANGED):
    return cv2.imdecode(np.frombuffer(Path(path).read_bytes(), np.uint8), flags)

def normalize(image):
    h,w=image.shape[:2]; target=1280/720; aspect=w/max(1,h)
    if aspect>target:
        cw=round(h*target); image=image[:,max(0,(w-cw)//2):max(0,(w-cw)//2)+cw]
    elif aspect<target:
        ch=round(w/target); top=min(max(0,h-ch),max(0,round((h-ch)*.72))); image=image[top:top+ch]
    return cv2.resize(image,(1280,720),interpolation=cv2.INTER_AREA)

def center(seed,row,col):
    ox,oy,sx,sy=seed
    return int(round(ox+(col-1)*sx)), int(round(oy+(row-1)*sy))

def alpha_crop(im):
    if im is None:return None
    if im.ndim==3 and im.shape[2]==4:
        a=im[:,:,3]; bg=np.zeros_like(im[:,:,:3]); bg[:]=18
        im=np.where(a[:,:,None]>8,im[:,:,:3],bg)
    return im

def norm_patch(im,size=72):
    im=cv2.resize(im,(size,size),interpolation=cv2.INTER_AREA)
    return im.astype(np.float32)/255.0

def masked_features(im):
    """Return comparable channels with shared center/core masks."""
    gray=cv2.cvtColor((im*255).astype(np.uint8),cv2.COLOR_BGR2GRAY).astype(np.float32)/255.0
    hsv=cv2.cvtColor((im*255).astype(np.uint8),cv2.COLOR_BGR2HSV).astype(np.float32)/255.0
    lab=cv2.cvtColor((im*255).astype(np.uint8),cv2.COLOR_BGR2LAB).astype(np.float32)/255.0
    blur=cv2.GaussianBlur(gray,(0,0),5); high=np.clip(gray-blur+0.5,0,1)
    gx=cv2.Sobel(gray,cv2.CV_32F,1,0,ksize=3); gy=cv2.Sobel(gray,cv2.CV_32F,0,1,ksize=3)
    grad=np.sqrt(gx*gx+gy*gy); grad/=max(float(grad.max()),1e-6)
    edge=cv2.Canny((gray*255).astype(np.uint8),45,125).astype(np.float32)/255.0
    yy,xx=np.ogrid[:gray.shape[0],:gray.shape[1]]; c=(gray.shape[0]-1)/2
    core=((xx-c)**2+(yy-c)**2<=24**2).astype(np.float32)
    inner=((xx-c)**2+(yy-c)**2<=29**2).astype(np.float32)
    return {"gray":gray,"high":high,"sat":hsv[:,:,1],"chroma":np.sqrt((lab[:,:,1]-.5)**2+(lab[:,:,2]-.5)**2),"grad":grad,"edge":edge,"core":core,"inner":inner}

def zncc(a,b,mask=None):
    if mask is None: mask=np.ones(a.shape[:2],np.float32)
    if a.ndim==3:a=np.mean(a,axis=2)
    if b.ndim==3:b=np.mean(b,axis=2)
    m=mask>0; x=a[m].astype(np.float32); y=b[m].astype(np.float32)
    x-=x.mean(); y-=y.mean(); den=np.linalg.norm(x)*np.linalg.norm(y)
    return float(np.dot(x,y)/den) if den>1e-6 else 0.0

def score_method(scene,temp,method,template_mask=None):
    sf,tf=masked_features(scene),masked_features(temp); core=sf["core"] if template_mask is None else sf["core"]*(template_mask>.12).astype(np.float32)
    if method=="color": return zncc(sf["gray"],tf["gray"])
    if method=="bg_suppressed": return zncc(sf["high"],tf["high"],core)
    if method=="hsv_lab": return .55*zncc(sf["sat"],tf["sat"],core)+.45*zncc(sf["chroma"],tf["chroma"],core)
    if method=="gradient": return zncc(sf["grad"],tf["grad"],core)
    if method=="canny": return zncc(sf["edge"],tf["edge"],core)
    if method=="alpha_mask": return .48*zncc(sf["gray"],tf["gray"],core)+.28*zncc(sf["sat"],tf["sat"],core)+.24*zncc(sf["grad"],tf["grad"],core)
    if method=="fused":
        return .34*zncc(sf["high"],tf["high"],core)+.26*zncc(sf["sat"],tf["sat"],core)+.22*zncc(sf["grad"],tf["grad"],core)+.18*zncc(sf["edge"],tf["edge"],core)
    raise ValueError(method)

def parse_truth(path):
    rows=[]
    for line in path.read_text(encoding="utf8").splitlines():
        if line.startswith("-"):
            rows.append([x.strip().replace("**","") for x in line[1:].strip().split("、")])
    return [x for row in rows for x in row]

def construction_id(stem):
    m=re.match(r"([1-6][a-j])",stem); return m.group(1) if m else None

def main():
    ap=argparse.ArgumentParser(); ap.add_argument("dataset",type=Path); ap.add_argument("--output",type=Path,default=ROOT.parent/"outputs"); args=ap.parse_args(); args.output.mkdir(parents=True,exist_ok=True)
    catalog=json.loads((ROOT/"config"/"map-constructions.json").read_text(encoding="utf8")); constructions={c["id"]:c for c in catalog["constructions"]}
    templates=[]
    for p in sorted((ROOT/"assets"/"nodes"/"node_color").glob("*.png")):
        if p.name not in LABELS: continue
        raw=decode(p); alpha=(raw[:,:,3] if raw.ndim==3 and raw.shape[2]==4 else np.full(raw.shape[:2],255,np.uint8)); im=alpha_crop(raw); ti=norm_patch(im); templates.append({"name":p.name,"label":LABELS[p.name],"image":ti,"features":masked_features(ti),"mask":cv2.resize(alpha,(72,72),interpolation=cv2.INTER_AREA).astype(np.float32)/255.0})
    methods=["color","bg_suppressed","hsv_lab","gradient","canny","alpha_mask","fused"]; rows=[]; visual=[]
    for image_path in sorted(args.dataset.glob("*.png")):
        cid=construction_id(image_path.stem); c=constructions.get(cid)
        if not c or f"{c['rows']}x{c['columns']}" not in SEEDS: continue
        image=normalize(decode(image_path,cv2.IMREAD_COLOR)); seed=SEEDS[f"{c['rows']}x{c['columns']}"]; valid=sorted((n["row"],n["column"]) for n in c["nodes"])
        truth=None; annotation=image_path.with_suffix(".md")
        started=time.perf_counter(); per_method={m:[] for m in methods}
        for row,col in valid:
            cx,cy=center(seed,row,col); patch=image[max(0,cy-36):cy+36,max(0,cx-36):cx+36]
            if patch.shape[:2]!=(72,72): patch=cv2.copyMakeBorder(patch,0,max(0,72-patch.shape[0]),0,max(0,72-patch.shape[1]),cv2.BORDER_REPLICATE)
            scene=norm_patch(patch); scene_features=masked_features(scene)
            for method in methods:
                ranked=sorted(((score_method(scene,t["image"],method,t.get("mask")),t["label"],t["name"]) for t in templates),reverse=True)
                per_method[method].append({"row":row,"column":col,"prediction":ranked[0][1],"top3":[{"label":x[1],"score":round(x[0],4),"template":x[2]} for x in ranked[:3]],"margin":ranked[0][0]-ranked[1][0]})
        elapsed=(time.perf_counter()-started)*1000
        if annotation.exists(): truth=parse_truth(annotation)
        for method in methods:
            pred=per_method[method]; n=min(len(pred),len(truth or []));
            rows.append({"image":image_path.name,"construction":cid,"method":method,"nodes":len(pred),"elapsedMs":elapsed,"paired":n,"top1":sum(pred[i]["prediction"]==(truth[i] if truth else "") for i in range(n))/max(1,n),"top3":sum(any(x["label"]==(truth[i] if truth else "") for x in pred[i]["top3"]) for i in range(n))/max(1,n) if n else None})
        fused=per_method["fused"]; overlay=image.copy()
        for item in fused:
            cx,cy=center(seed,item["row"],item["column"]); cv2.rectangle(overlay,(cx-36,cy-36),(cx+36,cy+36),(0,220,80),2); cv2.putText(overlay,f"{item['row']},{item['column']} {item['prediction'][:6]}",(cx-36,max(14,cy-39)),cv2.FONT_HERSHEY_SIMPLEX,.28,(255,255,255),1,cv2.LINE_AA)
        cv2.imwrite(str(args.output/f"{image_path.stem}-node-preprocess-fused.png"),overlay)
    summary={"methods":methods,"rows":rows,"supervisedImages":sorted({r["image"] for r in rows if r["paired"]}),"note":"Offline ablation; annotations are read only after pixel inference. Filename is used only to select the known evaluation construction, never by production recognition."}
    out=args.output/"node-preprocess-methods-results.json"; out.write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding="utf8"); print(json.dumps({"results":str(out),"rows":len(rows)},ensure_ascii=False,indent=2))

if __name__=="__main__": main()
