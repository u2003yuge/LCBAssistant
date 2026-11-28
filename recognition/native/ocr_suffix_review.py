"""Arbitrate exact OCR suffix conflicts with independent icon evidence."""
try:
    from .node_icon_verifier import classify_icon
except ImportError:
    from node_icon_verifier import classify_icon


def conflicting_views(item):
    first, second = item.get('primary') or {}, item.get('fallback') or {}
    if not all(v.get('accepted') and v.get('exact') and v.get('confidence',0)>=.80
               for v in (first,second)):
        return None
    a,b = first.get('prediction',''),second.get('prediction','')
    if not a or not b or a==b or not (a.endswith(b) or b.endswith(a)):
        return None
    if item.get('text') not in {a,b}:
        return None
    return {a:first,b:second}


def resolve_conflict(item, views, icon):
    labels = icon.get('labels',[])
    label = labels[0] if len(labels)==1 else None
    supported = (icon.get('status')=='confirmed' and icon.get('score',0)>=.80
                 and icon.get('margin',0)>=.15 and label in views)
    item['suffixConflictReview'] = {'status':'confirmed' if supported else 'ambiguous',
                                  'ocrLabels':list(views),'icon':icon}
    if supported and item.get('text')==label:
        return False
    item['beforeSuffixReview'] = {k:item.get(k) for k in
                                 ('text','confidence','semantic','decision','detected')}
    if supported:
        chosen = views[label]
        item.update(text=label,rawText=chosen.get('raw',''),confidence=chosen['confidence'],
                    semantic=dict(chosen,evidence='exact-ocr-and-icon-suffix-consensus'),
                    decision='ocr-suffix-icon-consensus',detected=True)
    else:
        item.update(text='未知节点',confidence=0.,detected=False,decision='ocr-suffix-conflict',
                    semantic={'prediction':'未知节点','accepted':False,
                              'evidence':'unresolved-exact-ocr-suffix-conflict'})
    return True


def review_suffix_conflicts(image, results, centers, pitch):
    reviewed = changed = 0
    for item in results:
        views = conflicting_views(item)
        if views is None or item.get('id') not in centers:
            continue
        icon = item.get('iconEvidence')
        if icon is None:
            icon = classify_icon(image,centers[item['id']],pitch)
        changed += int(resolve_conflict(item,views,icon))
        reviewed += 1
    return {'reviewed':reviewed,'changed':changed}
