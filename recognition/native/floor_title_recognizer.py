"""Independent current-frame floor title evidence; no sample metadata."""
import re
import cv2
import numpy as np

FLOOR_TITLES = {1:'玻利瓦尔肤层', 2:'甜美的伤口', 3:'血色空脉', 4:'受害者腐殖',
                5:'卡德霍之颅', 6:'源流交汇处', 0:'未萌生的摇篮'}


def title_region(image, content_roi=None):
    if content_roi is None:
        try:
            from .frame_geometry import content_bounds
        except ImportError:
            from frame_geometry import content_bounds
        content_roi = content_bounds(image)
    x,y,w,h = content_roi
    x0,y0 = max(0,round(x+w*.35)),max(0,round(y))
    x1,y1 = min(image.shape[1],round(x+w*.65)),min(image.shape[0],round(y+h*.052))
    return [x0,y0,max(0,x1-x0),max(0,y1-y0)]


def recognize_floor_title(image, recognize_batch, tighten, content_roi=None):
    roi = title_region(image,content_roi)
    x,y,w,h = roi
    if w < 16 or h < 6:
        return {'status':'unknown','floor':None,'roi':roi,'raw':'','confidence':0.}
    crop = image[y:y+h,x:x+w]
    # Group the light title glyphs, excluding the separate badge to their left.
    hsv = cv2.cvtColor(crop,cv2.COLOR_BGR2HSV)
    mask = ((hsv[:,:,1]<100)&(hsv[:,:,2]>100)).astype(np.uint8)*255
    mask = cv2.morphologyEx(mask,cv2.MORPH_CLOSE,np.ones((3,max(3,round(w*.025))),np.uint8))
    count,_,stats,_ = cv2.connectedComponentsWithStats(mask)
    boxes = [tuple(map(int,stats[i,:4])) for i in range(1,count)
             if stats[i,2] >= max(20,w*.1) and stats[i,3]>=6 and stats[i,2]>2*stats[i,3]]
    text_box = None
    if boxes:
        bx,by,bw,bh = min(boxes,key=lambda b:abs(b[0]+b[2]/2-w/2))
        x0,y0,x1,y1 = max(0,bx-2),max(0,by-2),min(w,bx+bw+2),min(h,by+bh+2)
        tight = crop[y0:y1,x0:x1]
        text_box = [x+x0,y+y0,x1-x0,y1-y0]
    else:
        tight = tighten(crop,'canny-tight-standard')
    values = recognize_batch([tight],max_width=192)
    raw,confidence = values[0] if values else ('',0.)
    compact = re.sub(r'[^\u3400-\u9fff]','',str(raw))
    matches = [floor for floor,title in FLOOR_TITLES.items() if compact == title]
    accepted = len(matches)==1 and np.isfinite(confidence) and confidence >= .80
    return {'status':'confirmed' if accepted else 'unknown',
            'floor':matches[0] if accepted else None,'roi':roi,'box':text_box,'raw':raw,
            'confidence':float(confidence),'algorithm':'MAA CTC top-center exact Chinese title'}


def fuse_floor_evidence(ranking, evidence, limit=3):
    candidates = ranking.get('candidates',[])
    if evidence.get('status')!='confirmed':
        return {**ranking,'candidates':candidates[:limit],'floorEvidence':evidence,'floorApplied':False}
    if not any(c.get('floor')==evidence.get('floor') for c in candidates):
        # A known title outside the shipped topology catalog cannot confirm an
        # unrelated floor. Keep geometry for inspection, but explicitly reject.
        return {**ranking,'candidates':[{**c,'ambiguous':i==0,'floorConflict':True}
                                       for i,c in enumerate(candidates[:limit])],
                'floorEvidence':evidence,'floorApplied':False,'unsupportedFloor':True,
                'geometryTop1':candidates[0]['id'] if candidates else None}
    fused = []
    for candidate in candidates:
        same_floor = candidate.get('floor')==evidence['floor']
        fused.append({**candidate,'geometryScore':candidate['score'],
                      'floorScore':float(same_floor),'score':.8*candidate['score']+.2*same_floor})
    fused.sort(key=lambda c:c['score'],reverse=True)
    for index,candidate in enumerate(fused):
        candidate['margin'] = candidate['score']-(fused[index+1]['score'] if index+1<len(fused) else 0.)
        candidate['marginFromBest'] = fused[0]['score']-candidate['score']
        candidate['floorConflict'] = candidate.get('floor') != evidence['floor']
        candidate['ambiguous'] = index==0 and (candidate['geometryScore']<.5 or candidate['margin']<.035
            or candidate.get('visibleFraction',1.)<.75 or candidate['floorConflict'])
    return {**ranking,'candidates':fused[:limit],'floorEvidence':evidence,'floorApplied':True,
            'geometryTop1':candidates[0]['id'] if candidates else None,
            'algorithm':ranking.get('algorithm','')+' + independent Chinese floor title'}
