"""Rank every configured BlackFlow construction using Canny node/road evidence.

This is an offline experiment. Pixel inference is completed before optional
annotation parsing for metrics. No filename semantics, history, localStorage or
recognition output is used by the scorer.
"""
from __future__ import annotations
import argparse, json, re, time
from pathlib import Path
import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
MAP_ROI = (79, 95, 1022, 504)
SEEDS = {"3x5": (438.0,242.0,101.0,101.0), "4x5": (438.0,194.0,101.0,101.0), "5x6": (387.0,145.0,101.0,100.0), "5x7": (337.5,144.0,100.75,101.0), "5x8": (286.75,145.0,100.75,99.5), "5x9": (236.0,145.0,100.75,100.0), "5x10": (121.0,141.0,100.75,100.25)}

def decode(path):
    image = cv2.imdecode(np.frombuffer(Path(path).read_bytes(), np.uint8), cv2.IMREAD_COLOR)
    if image is None: raise ValueError(f"cannot decode {path}")
    return image

def normalize(image):
    # Use the same bright-neutral title-bar removal as the production OCR
    # normalizer before applying fixed 1280x720 grid coordinates.
    h,w=image.shape[:2]; limit=min(90,max(1,h//8)); central=image[:limit,w//10:w*9//10]
    rows=cv2.cvtColor(central,cv2.COLOR_BGR2GRAY).mean(axis=1)
    saturation=cv2.cvtColor(central,cv2.COLOR_BGR2HSV)[:,:,1].mean(axis=1)
    bright=(rows>210)&(saturation<28); starts=np.where(bright[:min(12,len(bright))])[0]
    if len(starts):
        start=last=int(starts[0]); misses=0
        for row in range(start,len(bright)):
            if bright[row]:last=row;misses=0
            else:
                misses+=1
                if misses>=4:break
        top=last+1
        if 18<=top<=70:image=image[top:]
    h,w=image.shape[:2]; target=1280/720; aspect=w/max(1,h)
    if aspect>target:
        cw=round(h*target); left=max(0,(w-cw)//2); image=image[:,left:left+cw]
    elif aspect<target:
        ch=round(w/target); top=min(max(0,h-ch),max(0,round((h-ch)*.72))); image=image[top:top+ch]
    return cv2.resize(image,(1280,720),interpolation=cv2.INTER_AREA)

def parse_id(value):
    m=re.search(r"r(\d+)-c(\d+)$",value); return (int(m.group(1)),int(m.group(2))) if m else None

def center(seed, row, col):
    ox,oy,sx,sy=seed
    # MAA seeds are absolute 1280x720 coordinates; edge images are local to
    # MAP_ROI. Keep this conversion centralized for every candidate.
    return np.array([ox+(col-1)*sx-MAP_ROI[0], oy+(row-1)*sy-MAP_ROI[1]], np.float32)

def local_density(edges, p, radius=18):
    x,y=np.round(p).astype(int); x0=max(0,x-radius); y0=max(0,y-radius); x1=min(edges.shape[1],x+radius+1); y1=min(edges.shape[0],y+radius+1)
    if x1<=x0 or y1<=y0:return 0.0
    return float(np.count_nonzero(edges[y0:y1,x0:x1]))/((x1-x0)*(y1-y0))

def line_score(edges, first, second, width=7, margin=22, edge_distance=None):
    """Vectorized Chamfer-like road support along one grid edge."""
    a,b=np.asarray(first,np.float32),np.asarray(second,np.float32)
    d=b-a; length=float(np.linalg.norm(d))
    if length <= 2*margin: return 0.0
    u=d/max(length,1e-6); n=np.array([-u[1],u[0]],np.float32)
    count=max(8,int(length-2*margin))
    t=np.linspace(margin/length,1-margin/length,count,dtype=np.float32)
    points=a[None,:]+t[:,None]*d[None,:]
    offsets=np.arange(-width,width+1,dtype=np.float32)
    probes=np.rint(points[:,None,:]+offsets[None,:,None]*n[None,None,:]).astype(np.int32)
    xx=np.clip(probes[:,:,0],0,edges.shape[1]-1); yy=np.clip(probes[:,:,1],0,edges.shape[0]-1)
    if edge_distance is None:
        hits=edges[yy,xx].astype(bool)
        nearest=np.where(hits, np.abs(offsets)[None,:], width+1).min(axis=1)
    else:
        # Distance transform is much cheaper than scanning 15 pixels per sample.
        dist=edge_distance[yy,xx]
        nearest_idx=np.argmin(dist,axis=1)
        nearest=np.abs(offsets[nearest_idx])
        hits=dist[np.arange(dist.shape[0]),nearest_idx] <= 2.25
    support=float(np.mean(hits))
    proximity=1-min(1,float(np.mean(nearest[hits]))/width) if np.any(hits) else 0.0
    return .72*support+.28*proximity

def local_color_features(hsv, lab, p, radius=18):
    """Cheap node-presence evidence; semantic classification still uses templates/OCR."""
    x,y=np.rint(p).astype(int)
    x0=max(0,x-radius); y0=max(0,y-radius); x1=min(hsv.shape[1],x+radius+1); y1=min(hsv.shape[0],y+radius+1)
    if x1<=x0 or y1<=y0: return {'saturation':0.0,'value':0.0,'chroma':0.0,'contrast':0.0,'presence':0.0}
    h=hsv[y0:y1,x0:x1].astype(np.float32)
    l=lab[y0:y1,x0:x1].astype(np.float32)
    sat=float(np.mean(h[:,:,1])/255.0); val=float(np.mean(h[:,:,2])/255.0)
    chroma=float(np.mean(np.linalg.norm(l[:,:,:2]-128.0,axis=2))/181.0)
    cy,cx=h.shape[0]//2,h.shape[1]//2; inner=h[max(0,cy-7):cy+8,max(0,cx-7):cx+8,2]
    ring=np.concatenate([h[:4,:,2].ravel(),h[-4:,:,2].ravel(),h[:, :4,2].ravel(),h[:, -4:,2].ravel()])
    contrast=float(np.clip((np.mean(inner)-np.mean(ring))/80.0+0.5,0,1)) if ring.size else 0.0
    presence=float(np.clip(.28*sat+.22*val+.25*chroma+.25*contrast,0,1))
    return {'saturation':sat,'value':val,'chroma':chroma,'contrast':contrast,'presence':presence}

def score_construction(edges, construction, feature_cache, road_cache):
    seed=SEEDS.get(f"{construction['rows']}x{construction['columns']}")
    if seed is None:return None
    valid={(n['row'],n['column']) for n in construction['nodes']}
    expected=set();
    for a,b in construction.get('edges',[]):
        pa,pb=parse_id(a),parse_id(b)
        if pa and pb: expected.add(tuple(sorted((pa,pb))))
    # Fixed-grid local edge density supplies occupancy evidence. Invalid cells
    # are explicitly penalized if they contain a node-like edge cluster.
    valid_density=[]; invalid_density=[]; valid_presence=[]; invalid_presence=[]
    for row in range(1,construction['rows']+1):
        for col in range(1,construction['columns']+1):
            key=(construction['rows'],construction['columns'],row,col)
            f=feature_cache[key]
            d=f['density']; p=f['presence']
            (valid_density if (row,col) in valid else invalid_density).append(d)
            (valid_presence if (row,col) in valid else invalid_presence).append(p)
    node_sep=(float(np.mean(valid_density)) - float(np.mean(invalid_density) if invalid_density else 0.0))
    color_sep=(float(np.mean(valid_presence)) - float(np.mean(invalid_presence) if invalid_presence else 0.0))
    node_sep=(float(np.mean(valid_density)) - float(np.mean(invalid_density) if invalid_density else 0.0))
    color_sep=(float(np.mean(valid_presence)) - float(np.mean(invalid_presence) if invalid_presence else 0.0))
    node_score=float(np.clip(.42 + node_sep*15 + color_sep*.55,0,1))
    all_pairs=[]; expected_scores=[]; absent_scores=[]
    for row,col in sorted(valid):
        for other in ((row,col+1),(row+1,col)):
            if other not in valid:continue
            pair=tuple(sorted(((row,col),other))); s=road_cache[(construction['rows'],construction['columns'],pair)]; all_pairs.append(s)
            (expected_scores if pair in expected else absent_scores).append(s)
    road_mean=float(np.mean(expected_scores)) if expected_scores else 0.0
    nonroad_mean=float(np.mean(absent_scores)) if absent_scores else 0.0
    road_sep=float(np.clip(.5 + (road_mean-nonroad_mean)*1.8,0,1))
    # Expected-edge recall-like evidence is useful, but keep it separate for
    # diagnostics rather than pretending it is supervised accuracy.
    road_presence=float(np.mean([s>=.34 for s in expected_scores])) if expected_scores else 0.0
    # Penalize unsupported expected edges and reward a compact, coherent road
    # graph.  This is intentionally a small geometric correction; the tested
    # baseline remains dominant and low-margin candidates stay ambiguous.
    expected_missing=max(0.0,1.0-road_presence)
    score=.40*node_score+.40*road_sep+.20*road_presence-.04*expected_missing
    return {'score':score,'nodeScore':node_score,'colorSeparation':color_sep,'roadScore':road_sep,'roadPresence':road_presence,'expectedEdgeMean':road_mean,'nonEdgeMean':nonroad_mean,'validCells':len(valid),'invalidCells':construction['rows']*construction['columns']-len(valid),'expectedEdges':len(expected),'testedPairs':len(all_pairs)}

def truth_from_annotation(path):
    if not path or not path.exists():return None
    first=path.read_text(encoding='utf-8').splitlines()
    for line in first:
        m=re.search(r"(?:#+\s*)?([1-6][a-j])(?:[_ ].*)?$",line.strip())
        if m:return m.group(1)
    return None

def main():
    ap=argparse.ArgumentParser(); ap.add_argument('dataset',type=Path); ap.add_argument('--output',type=Path,default=ROOT.parent/'outputs'); args=ap.parse_args(); args.output.mkdir(parents=True,exist_ok=True)
    catalog=json.loads((ROOT/'config'/'map-constructions.json').read_text(encoding='utf8')); constructions=catalog['constructions']
    rows=[]; all_started=time.perf_counter()
    for image_path in sorted(args.dataset.glob('*.png')):
        image_started=time.perf_counter()
        game=normalize(decode(image_path)); x,y,w,h=MAP_ROI; roi=game[y:y+h,x:x+w]
        gray=cv2.cvtColor(roi,cv2.COLOR_BGR2GRAY)
        blurred=cv2.GaussianBlur(gray,(3,3),0)
        edges=cv2.Canny(blurred,45,125)
        # One distance transform replaces the nested edge-normal pixel scans.
        edge_distance=cv2.distanceTransform((edges==0).astype(np.uint8),cv2.DIST_L2,3)
        hsv=cv2.cvtColor(roi,cv2.COLOR_BGR2HSV)
        lab=cv2.cvtColor(roi,cv2.COLOR_BGR2LAB)
        feature_cache={}; road_cache={}
        for shape, seed in SEEDS.items():
            rows_n, cols_n=map(int,shape.split('x'))
            for row in range(1,rows_n+1):
                for col in range(1,cols_n+1):
                    p=center(seed,row,col)
                    feature_cache[(rows_n,cols_n,row,col)] = {
                        'density':local_density(edges,p),
                        **local_color_features(hsv,lab,p),
                    }
            for row in range(1,rows_n+1):
                for col in range(1,cols_n+1):
                    if col < cols_n:
                        pair=tuple(sorted(((row,col),(row,col+1))))
                        road_cache[(rows_n,cols_n,pair)] = line_score(edges,center(seed,row,col),center(seed,row,col+1),edge_distance=edge_distance)
                    if row < rows_n:
                        pair=tuple(sorted(((row,col),(row+1,col))))
                        road_cache[(rows_n,cols_n,pair)] = line_score(edges,center(seed,row,col),center(seed,row+1,col),edge_distance=edge_distance)
        started=time.perf_counter(); ranked=[]
        for c in constructions:
            value=score_construction(edges,c,feature_cache,road_cache)
            if value: ranked.append({'id':c['id'],'floor':c['floor'],**value})
        ranked.sort(key=lambda v:v['score'],reverse=True); best=ranked[0]; truth=truth_from_annotation(image_path.with_suffix('.md'))
        margin=best['score']-(ranked[1]['score'] if len(ranked)>1 else 0)
        # Visualize top candidate: green detected expected roads, red expected
        # roads below threshold, orange extra edges.
        c=next(c for c in constructions if c['id']==best['id']); seed=SEEDS[f"{c['rows']}x{c['columns']}"]; valid={(n['row'],n['column']) for n in c['nodes']}; expected=set()
        for a,b in c.get('edges',[]):
            pa,pb=parse_id(a),parse_id(b)
            if pa and pb: expected.add(tuple(sorted((pa,pb))))
        overlay=roi.copy()
        for row,col in sorted(valid):
            for other in ((row,col+1),(row+1,col)):
                if other not in valid:continue
                pair=tuple(sorted(((row,col),other))); ev=road_cache[(c['rows'],c['columns'],pair)]; pa=center(seed,row,col).astype(int); pb=center(seed,*other).astype(int)
                if ev>=.34: color=(0,255,0) if pair in expected else (0,165,255)
                else: color=(0,0,255) if pair in expected else (70,70,70)
                cv2.line(overlay,tuple(pa),tuple(pb),color,2,cv2.LINE_AA)
        cv2.putText(overlay,f"Canny construction ranking | pred={best['id']} score={best['score']:.3f} margin={margin:.3f}",(8,20),cv2.FONT_HERSHEY_SIMPLEX,.42,(255,255,255),1,cv2.LINE_AA)
        out_img=args.output/f"{image_path.stem}-canny-construction-ranking.png"; cv2.imwrite(str(out_img),overlay)
        total_elapsed=(time.perf_counter()-image_started)*1000
        rows.append({'image':image_path.name,'truth':truth,'prediction':best['id'],'correct':bool(truth and truth==best['id']),'margin':margin,'scoreElapsedMs':(time.perf_counter()-started)*1000,'elapsedMs':total_elapsed,'top3':ranked[:3]})
    scored=[r for r in rows if r['truth']]; timings=np.asarray([r['elapsedMs'] for r in rows],np.float64)
    summary={'images':len(rows),'supervisedImages':len(scored),'top1Correct':sum(r['correct'] for r in scored),'top1Accuracy':sum(r['correct'] for r in scored)/max(1,len(scored)),'meanElapsedMs':float(np.mean(timings)) if len(timings) else 0.0,'p50ElapsedMs':float(np.percentile(timings,50)) if len(timings) else 0.0,'p95ElapsedMs':float(np.percentile(timings,95)) if len(timings) else 0.0,'rows':rows,'totalElapsedMs':(time.perf_counter()-all_started)*1000}
    path=args.output/'canny-construction-ranking-results.json'; path.write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding='utf8'); print(json.dumps({'results':str(path),'images':len(rows),'supervisedImages':len(scored),'top1Accuracy':summary['top1Accuracy'],'meanElapsedMs':summary['meanElapsedMs'],'p50ElapsedMs':summary['p50ElapsedMs'],'p95ElapsedMs':summary['p95ElapsedMs']},ensure_ascii=False,indent=2))

if __name__=='__main__':main()
