"""Stateless node-icon verification on a fitted lattice.

Only shipped MAA artwork is cached. Neither sample identifiers nor reference
screenshots are accepted. Ambiguous semantic aliases remain a candidate set.
"""
from functools import lru_cache
from concurrent.futures import ThreadPoolExecutor
import os
import cv2
import numpy as np
try:
    from .shared_template_correlation import CorrelationWindows, template_terms
except ImportError:
    from shared_template_correlation import CorrelationWindows, template_terms

try:
    from .node_attributes import artwork, match_artwork
except ImportError:
    from node_attributes import artwork, match_artwork


ICON_LABELS = {
    'battle_normal': ('作战',), 'battle_elite': ('紧急作战',),
    'battle_savage': ('“居民”据点',), 'incident': ('不期而遇',),
    'shop': ('诡意行商',), 'rest': ('安全的角落',), 'light': ('羽瞰点',),
    'wish': ('得偿所愿','失与得','命运所指'), 'portal': ('误入奇境',),
    'employ': ('应急助力',), 'expedition': ('先行一步',),
    'scrap_shop': ('秘境行商',), 'door': ('曲折密道',),
    'hide_battle': ('未知的凶戾',), 'hide_invisible': ('未知的诡秘',),
    'final': ('险路尽头',), 'empty': ('林间空地',),
    'battle_mid_boss_shwksc': ('险路恶敌',),
    'battle_mid_boss_shsgzd': ('险路恶敌',),
    'battle_boss_cadejo': ('险路恶敌',),
    'duel': ('狭路相逢',), 'evacuate': ('险路小径',),
}


def resolve_mode(mode, pitch, frame_transform=None, input_scale=1.):
    if mode not in {'off','auto','observe','fuse'}:
        raise ValueError('nodeIconMode must be off, auto, observe or fuse')
    input_scale = float(input_scale)
    if not np.isfinite(input_scale) or not 0 < input_scale <= 64:
        raise ValueError('nodeIconSourceScale must be finite and between 0 and 64')
    matrix = (frame_transform or {}).get('frameToSource', [[input_scale,0,0],[0,input_scale,0]])
    source_pitch = pitch*min(float(matrix[0][0]),float(matrix[1][1]))
    if mode == 'auto':
        mode = 'fuse' if 0 < source_pitch < 80 else 'off'
    return mode, source_pitch


def templates():
    sigma = float(os.environ.get('LCB_ICON_TEMPLATE_BLUR','0'))
    if not np.isfinite(sigma) or not 0 <= sigma <= 4:
        raise ValueError('LCB_ICON_TEMPLATE_BLUR must be finite and between 0 and 4')
    catalog = os.environ.get('LCB_ICON_CATALOG','complete')
    if catalog not in {'legacy','complete'}:
        raise ValueError('LCB_ICON_CATALOG must be legacy or complete')
    return prepared_templates(sigma,catalog)


@lru_cache(maxsize=8)
def prepared_templates(sigma=0.,catalog='complete',scales=(.8,.95,1.1,1.25)):
    values = []
    for ident, labels in ICON_LABELS.items():
        if catalog == 'legacy' and ident in {'duel','evacuate'}:
            continue
        image = artwork('recognition/maa/blackflow/'+ident+'.png')
        if image is None:
            continue
        gray = image if image.ndim==2 else cv2.cvtColor(image[:,:,:3], cv2.COLOR_BGR2GRAY)
        histogram = color_histogram(image)
        for scale in scales:
            resized = cv2.resize(gray,None,fx=scale,fy=scale,interpolation=cv2.INTER_AREA)
            if sigma > 0:
                resized = cv2.GaussianBlur(resized,(0,0),sigma)
            values.append((ident,labels,resized,histogram))
    return values


@lru_cache(maxsize=8)
def correlation_terms(sigma=0., catalog='complete'):
    return [template_terms(item[2]) for item in prepared_templates(sigma, catalog)]


def color_histogram(image):
    if image.ndim!=3:
        return None
    hsv = cv2.cvtColor(image[:,:,:3],cv2.COLOR_BGR2HSV)
    return hsv_histogram(hsv)


def hsv_histogram(hsv):
    mask = ((hsv[:,:,1]>65)&(hsv[:,:,2]>25)).astype(np.uint8)
    histogram = cv2.calcHist([hsv],[0],mask,[18],[0,180]).ravel()
    return histogram/histogram.sum() if histogram.sum()>=10 else None


def rank_matches(matches, patch, use_color, prune=True):
    """Exact Top-3 with an upper bound on the nonnegative color contribution."""
    hsv = cv2.cvtColor(patch,cv2.COLOR_BGR2HSV) if use_color else None
    grouped = {}
    ordered = sorted(matches, key=lambda m: (.8*m['score']+.2 if use_color and
                     m['histogram'] is not None else m['score']), reverse=True)
    for match in ordered:
        score = match['score']
        histogram = match['histogram']
        bound = .8*score+.2 if use_color and histogram is not None else score
        if prune and len(grouped)>=3 and bound < sorted(
                (v['score'] for v in grouped.values()),reverse=True)[2]:
            break
        x,y,w,h = match['localBox']
        color_score = None
        if use_color and histogram is not None:
            observed = hsv_histogram(hsv[y:y+h,x:x+w])
            if observed is not None:
                color_score = float(np.clip(np.sum(np.sqrt(observed*histogram)),0,1))
                score = .8*score+.2*color_score
        key = tuple(match['labels'])
        if score > grouped.get(key,{}).get('score',-1):
            grouped[key] = {k:v for k,v in match.items() if k not in {'histogram','localBox'}}
            grouped[key].update(score=float(score),grayScore=match['score'],colorScore=color_score)
    return sorted(grouped.values(),key=lambda x:x['score'],reverse=True)[:3]


def refine_alpha_candidates(image, center, pitch, candidates):
    """Recheck ambiguous organ icons using their opaque core, not the glow."""
    if not candidates or (candidates[0]['score'] >= .80 and
            candidates[0]['score']-(candidates[1]['score'] if len(candidates)>1 else 0) >= .10):
        return candidates
    filenames = {'hide_battle':'icon_hide_battle.png','hide_invisible':'icon_hide_invisible$0.png'}
    if not any(c['template'] in filenames for c in candidates):
        return candidates
    cx,cy = center
    x0,y0 = max(0,int(np.floor(cx-pitch))),max(0,int(np.floor(cy-pitch)))
    x1,y1 = min(image.shape[1],int(np.ceil(cx+pitch))),min(image.shape[0],int(np.ceil(cy+pitch)))
    gray = cv2.cvtColor(image[y0:y1,x0:x1],cv2.COLOR_BGR2GRAY)
    for candidate in candidates:
        if candidate['template'] not in filenames:
            continue
        evidence = match_artwork(gray,'nodes/node_color/'+filenames[candidate['template']],
                                 pitch,(cx-x0,cy-y0),(.75,.9,1.05,1.2,1.35))
        candidate['alphaScore'] = evidence['score']
        if evidence['score'] > candidate['score']:
            box = evidence['box']
            candidate.update(baseScore=candidate['score'],score=evidence['score'],
                             box=[box[0]+x0,box[1]+y0,box[2],box[3]],alphaRecovered=True)
    return sorted(candidates,key=lambda c:c['score'],reverse=True)


def classify_icon(image, center, pitch, refine_scale=False):
    if not np.isfinite(pitch) or pitch <= 0:
        return {'status':'unknown','candidates':[]}
    cx,cy = center
    radius = pitch*.40
    if not np.isfinite([cx,cy]).all() or not (
            radius <= cx < image.shape[1]-radius and radius <= cy < image.shape[0]-radius):
        return {'status':'unknown','reason':'clipped-icon','candidates':[]}
    # Sampling only this icon's neighborhood bounds translation search and
    # keeps repeated objects on adjacent cells independent.
    affine = np.array([[pitch/101.,0,cx-radius], [0,pitch/101.,cy-radius]],np.float32)
    patch = cv2.warpAffine(image,affine,(81,81),flags=cv2.INTER_LINEAR|cv2.WARP_INVERSE_MAP)
    gray = cv2.cvtColor(patch,cv2.COLOR_BGR2GRAY)
    matches = []
    prepared = templates()
    if refine_scale:
        prepared = prepared_templates(float(os.environ.get('LCB_ICON_TEMPLATE_BLUR','0')),
                                      os.environ.get('LCB_ICON_CATALOG','complete'),
                                      tuple(i/40 for i in range(32,51)))
    shared = not refine_scale and os.environ.get('LCB_ICON_CORRELATION', 'opencv') == 'shared'
    windows = CorrelationWindows(gray) if shared else None
    terms = correlation_terms(float(os.environ.get('LCB_ICON_TEMPLATE_BLUR','0')),
                              os.environ.get('LCB_ICON_CATALOG','complete')) if shared else None
    for index, (ident, labels, template, histogram) in enumerate(prepared):
        if template.shape[0]>81 or template.shape[1]>81:
            continue
        response = windows.match(template, terms[index]) if shared else cv2.matchTemplate(gray,template,cv2.TM_CCOEFF_NORMED)
        _,score,_,location = cv2.minMaxLoc(response)
        if not np.isfinite(score):
            continue
        x,y = location
        h,w = template.shape
        matches.append({'labels':list(labels),'template':ident,'score':float(score),
                        'histogram':histogram,'localBox':(x,y,w,h),
                        'box':[float(cx-radius+x*pitch/101),float(cy-radius+y*pitch/101),
                               float(w*pitch/101),float(h*pitch/101)]})
    use_color = os.environ.get('LCB_ICON_COLOR','1')=='1'
    candidates = rank_matches(matches,patch,use_color)
    alpha_mode = os.environ.get('LCB_ICON_ALPHA','on')
    if alpha_mode not in {'off','on'}:
        raise ValueError('LCB_ICON_ALPHA must be off or on')
    if alpha_mode == 'on':
        candidates = refine_alpha_candidates(image,center,pitch,candidates)
    if not candidates:
        return {'status':'unknown','candidates':[]}
    best = candidates[0]
    margin = best['score']-(candidates[1]['score'] if len(candidates)>1 else 0)
    accepted = best['score']>=.70 and margin>=.10
    evidence = {'status':'confirmed' if accepted else 'ambiguous','score':best['score'],
            'margin':margin,'labels':best['labels'],'candidates':candidates[:3],
            'algorithm':'fitted-grid MAA multiscale TM_CCOEFF_NORMED'+
                        (' + HSV histogram Bhattacharyya coefficient' if use_color else '')+
                        (' + opaque-core alpha-weighted ZNCC' if any('alphaScore' in c for c in candidates) else '')}
    if os.environ.get('LCB_BOSS_SEMANTIC_REVIEW', '1') == '1':
        try:
            from .boss_semantic_review import review_boss_semantics
        except ImportError:
            from boss_semantic_review import review_boss_semantics
        evidence = review_boss_semantics(image, center, pitch, evidence)
    if refine_scale:
        evidence['scaleRefinement'] = {'minimum':.8,'maximum':1.25,'step':.025,
                                     'count':19,'allTemplateClasses':True}
    return evidence


def needs_review(item):
    semantic = item.get('semantic') or {}
    text = item.get('text')
    return (text=='未知节点' or not semantic.get('accepted',True)
            or float(item.get('confidence',0))<.80
            or (text in {'空节点','林间空地'} and (item.get('textEvidence') or {}).get('hasText')))


def can_skip_ocr_fallback(evidence, primary):
    if (evidence.get('status') != 'confirmed' or len(evidence.get('labels', [])) != 1
            or evidence.get('score', 0) < .80 or evidence.get('margin', 0) < .15
            or evidence['labels'][0] in {'林间空地', '空节点'}):
        return False
    if primary.get('accepted') and primary.get('prediction') not in {'未知节点','空节点','林间空地'}:
        return primary['prediction'] == evidence['labels'][0]
    return True


def verify_nodes(image, results, centers, pitch, mode='observe', observations_by_id=None):
    targets = [item for item in results if item.get('id') in centers and needs_review(item)]
    if not targets:
        return {'reviewed':0,'changed':0,'mode':mode}
    templates()
    def classify(item):
        if observations_by_id is not None and item['id'] in observations_by_id:
            return observations_by_id[item['id']]
        return classify_icon(image,centers[item['id']],pitch)
    workers = max(1,min(len(targets),4,int(os.environ.get('LCB_ICON_WORKERS','4'))))
    if workers == 1:
        observations = list(map(classify,targets))
    else:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            observations = list(pool.map(classify,targets))
    changes = 0
    for item, evidence in zip(targets,observations):
        item['iconEvidence'] = evidence
        if mode != 'fuse' or evidence['status']!='confirmed' or len(evidence['labels'])!=1:
            continue
        label = evidence['labels'][0]
        label = '空节点' if label=='林间空地' else label
        if label == item.get('text'):
            continue
        # A contradictory readable label is not silently overridden by an
        # icon. Empty/no-CJK and rejected OCR can be recovered independently.
        semantic = item.get('semantic') or {}
        strong_ocr = (semantic.get('accepted') and item.get('text') not in {'空节点','林间空地','未知节点'}
                      and float(item.get('confidence',0))>=.80)
        item['ocrBeforeIcon'] = {k:item.get(k) for k in ('text','confidence','semantic','decision','detected')}
        item['text'] = '未知节点' if strong_ocr else label
        item['confidence'] = evidence['score']
        item['detected'] = item['text'] not in {'空节点','未知节点'}
        item['decision'] = 'icon-ocr-conflict' if strong_ocr else 'maa-icon-recovery'
        item['semantic'] = {'prediction':item['text'],'accepted':not strong_ocr,
                            'confidence':evidence['score'],'exact':False,
                            'margin':evidence['margin'],'evidence':'maa-icon'}
        changes += 1
    return {'reviewed':len(targets),'changed':changes,'mode':mode}
