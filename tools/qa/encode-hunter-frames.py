"""Encode alpha silhouettes on their full source canvas; keep a per-clip measurement."""
import base64
import json
from pathlib import Path
import subprocess
import sys
import cv2
import numpy as np

cv2.setNumThreads(1)
target = Path(sys.argv[1])
data = json.loads(sys.argv[2])
ffmpeg = Path("node_modules/ffmpeg-static/ffmpeg.exe")
size = 384
samples = []
seen_edges = 0
count = 0
encoder = subprocess.Popen([str(ffmpeg), "-loglevel","error","-y","-f","rawvideo","-pix_fmt","bgra","-s",f"{size}x{size}",
    "-r",str(data["fps"]),"-i","-","-an","-c:v","libvpx-vp9","-pix_fmt","yuva420p","-auto-alt-ref","0",
    "-deadline","realtime","-cpu-used","6","-threads","2","-row-mt","1","-b:v","0","-crf","21",str(target)+".webm"],stdin=subprocess.PIPE)
radius=max(.75,min(12,2.76/data.get("spriteScale",.84)))
kernel_size=int(np.ceil(radius))
# Grayscale dilation is continuous in source opacity. A one-pixel speck is removed
# by the opening before dilation; fading a limb gradually fades its outline.
def disk(r):
    d=max(1,int(r))
    return cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(2*d+1,2*d+1))
lower=disk(int(np.floor(radius)))
upper=disk(kernel_size)
fraction=radius-np.floor(radius)
seed_kernel=disk(1)
def frames():
    if "source" not in data:
        for line in sys.stdin.buffer:
            yield cv2.imdecode(np.frombuffer(base64.b64decode(line),np.uint8), cv2.IMREAD_UNCHANGED)
        return
    decoder=subprocess.Popen([str(ffmpeg),"-v","error","-c:v",data["decoder"],"-i",data["source"],"-vf","fps=30,scale=384:384:force_original_aspect_ratio=decrease,pad=384:384:(ow-iw)/2:oh-ih:color=black@0","-pix_fmt","bgra","-f","rawvideo","-"],stdout=subprocess.PIPE)
    try:
        while raw:=decoder.stdout.read(size*size*4):
            yield np.frombuffer(raw,np.uint8).reshape(size,size,4).copy()
    finally:
        decoder.stdout.close()
        if decoder.wait():raise RuntimeError("Source decoder failed")
for image in frames():
    if image.shape[2]==3:
        image=cv2.cvtColor(image,cv2.COLOR_BGR2BGRA)
    a=image[:,:,3]
    mask=(a>=100).astype(np.uint8)
    n,labels,stats,_=cv2.connectedComponentsWithStats(mask,8)
    if n>1:
        stats[0,4]=0
        largest=np.argmax(stats[:,4])
        ys,xs=np.where(labels==largest)
        foot=np.quantile(ys,.985)
        samples.append([float(np.median(xs[ys>=foot])),float(foot),float(np.sqrt(len(xs)))])
    seed=cv2.morphologyEx(a,cv2.MORPH_OPEN,seed_kernel)
    seed=np.clip((seed.astype(np.float32)-8)/247,0,1)
    outer=(1-fraction)*cv2.dilate(seed,lower)+fraction*cv2.dilate(seed,upper)
    rim=cv2.GaussianBlur(outer,(3,3),.48)
    source=a.astype(np.float32)/255
    opacity=source+rim*(1-source)
    weight=rim*(1-source)
    rgb=(image[:,:,:3].astype(np.float32)*source[:,:,None]+255*weight[:,:,None])/np.maximum(opacity[:,:,None],1e-6)
    image[:,:,:3]=np.rint(rgb).astype(np.uint8)
    image[:,:,3]=np.rint(255*opacity).astype(np.uint8)
    seen_edges+=int(np.any(image[[0,-1],:,3]>96) or np.any(image[:,[0,-1],3]>96))
    if count==0 or count==data.get("frames",0)//2:cv2.imwrite(str(target)+".png",image)
    encoder.stdin.write(image.tobytes())
    count+=1
encoder.stdin.close()
if encoder.wait() or not count or count!=data.get("frames",count):raise RuntimeError(f"Frame count mismatch: {target} ({count})")
data.update(frames=count,outline="coverage-v1",edgeFrames=seen_edges)
data["footX"],data["footY"],data["body"]=np.median(samples,axis=0).tolist() if samples else [192,360,0]
Path(str(target)+".json").write_text(json.dumps(data),encoding="utf8")
