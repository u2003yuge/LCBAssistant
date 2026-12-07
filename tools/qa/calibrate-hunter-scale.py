"""Compare local model features across poses on identical display canvases."""
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from collections import defaultdict
import json
import math
import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "outputs/hunter-clip-audit"
cv2.setNumThreads(1)


def features(path):
    video = cv2.VideoCapture(str(ROOT / "assets" / path))
    frames = []
    try:
        for fraction in (.04, .48, .92):
            video.set(cv2.CAP_PROP_POS_FRAMES, int((video.get(cv2.CAP_PROP_FRAME_COUNT)-1)*fraction))
            ok, frame = video.read()
            if not ok:
                continue
            h, w = frame.shape[:2]
            gray = cv2.cvtColor(cv2.resize(frame, (round(w*384/max(h,w)), round(h*384/max(h,w)))), cv2.COLOR_BGR2GRAY)
            points, desc = cv2.SIFT_create(nfeatures=270).detectAndCompute(gray, None)
            if desc is not None and len(desc) >= 8:
                frames.append((np.float32([p.pt for p in points]), desc))
    finally:
        video.release()
    return frames


def ratio(source, reference):
    estimates = []
    for src, desc in source:
        for dst, target in reference:
            matches = [a for a,b in cv2.BFMatcher().knnMatch(desc,target,k=2) if a.distance < .73*b.distance]
            if len(matches) < 8:
                continue
            a = src[[m.queryIdx for m in matches]]
            b = dst[[m.trainIdx for m in matches]]
            transform, inliers = cv2.estimateAffinePartial2D(a,b,method=cv2.RANSAC,ransacReprojThreshold=2)
            if transform is None or inliers.sum() < 7:
                continue
            if np.ptp(a[inliers.ravel()==1],axis=0).min() < 12:
                continue
            scale = math.hypot(*transform[0,:2])
            if .35 < scale < 3:
                estimates.append((scale,int(inliers.sum())))
    if not estimates:
        return None
    best = max(estimates,key=lambda e:sum(n for s,n in estimates if abs(math.log(s/e[0]))<.045))[0]
    cluster = [(s,n) for s,n in estimates if abs(math.log(s/best))<.045]
    if sum(n for _,n in cluster)<22 or len(cluster)<2:
        return None
    return round(float(np.median([s for s,_ in cluster])),3)


def main():
    report=json.loads((OUT/"clips.json").read_text())
    paths=sorted(report["metrics"])
    with ThreadPoolExecutor(4) as pool:
        data=dict(zip(paths,pool.map(features,paths)))
    results={}
    for hunter,slots in report["slots"].items():
        groups=defaultdict(dict)
        for slot,path in slots.items():
            group,_,key=slot.rpartition(".")
            groups[group][key]=path
        for group,clips in groups.items():
            ref=next((clips[k] for k in ("idle","relax","move","default") if k in clips and data[clips[k]]),None)
            ref=ref or next((p for p in clips.values() if data[p]),None)
            if not ref: continue
            measured={ref:1.0}
            # Loop/attack counterparts can bridge a transition with very few shared pixels.
            for level in range(2):
                anchors = list(measured)
                for path in dict.fromkeys(clips.values()):
                    if path in measured:continue
                    for pivot in anchors:
                        scale=ratio(data[path],data[pivot])
                        if scale is not None:
                            measured[path]=round(scale*measured[pivot],3)
                            break
            for path in dict.fromkeys(clips.values()):
                results.setdefault(path,dict(reference=ref,scale=measured.get(path)))
    (OUT/"scales.json").write_text(json.dumps(results,indent=2))
    print("Measured",sum(v["scale"] is not None for v in results.values()),"of",len(results),flush=True)

if __name__=="__main__":
    main()
