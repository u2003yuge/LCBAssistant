"""Full sprite semantic competition for ambiguous MAA BOSS candidates."""
import cv2
import os

try:
    from .node_attributes import BOSSES, match_artwork
except ImportError:
    from node_attributes import BOSSES, match_artwork


SPRITES = {
    'battle_normal': 'icon_battle_normal$0.png',
    'battle_elite': 'icon_battle_elite$0.png',
    'battle_savage': 'icon_battle_savage$0.png',
    'incident': 'icon_incident.png', 'shop': 'icon_shop$0.png',
    'rest': 'icon_rest.png', 'light': 'icon_light.png', 'wish': 'icon_wish.png',
    'portal': 'icon_portal.png', 'employ': 'icon_employ.png',
    'expedition': 'icon_expedition$0.png', 'scrap_shop': 'icon_scrap_shop.png',
    'door': 'icon_door$0.png', 'hide_battle': 'icon_hide_battle.png',
    'hide_invisible': 'icon_hide_invisible$0.png', 'final': 'icon_final.png',
    'empty': 'icon_empty$0.png', 'duel': 'icon_duel$0.png', 'evacuate': 'icon_evacuate.png',
}


def review_boss_semantics(image, center, pitch, evidence):
    candidates = evidence.get('candidates', [])
    if evidence.get('status') == 'confirmed' or not any(
            '险路恶敌' in c.get('labels', []) for c in candidates):
        return evidence
    competitors = [c for c in candidates if c.get('template') in SPRITES]
    if not competitors:
        return evidence
    mode = os.environ.get('LCB_BOSS_REVIEW_SCALE', '80')
    if mode not in {'native', '80'}:
        raise ValueError('LCB_BOSS_REVIEW_SCALE must be native or 80')
    scale = min(1., 80./pitch) if mode == '80' else 1.
    if scale < 1.:
        image = cv2.resize(image, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        center = tuple(value*scale for value in center)
        pitch *= scale
    cx, cy = center
    x0, y0 = max(0, int(cx-pitch)), max(0, int(cy-pitch))
    x1, y1 = min(image.shape[1], int(cx+pitch)), min(image.shape[0], int(cy+pitch))
    gray = cv2.cvtColor(image[y0:y1, x0:x1], cv2.COLOR_BGR2GRAY)
    entries = [(ident, filename, ['险路恶敌']) for ident, filename in BOSSES.items()]
    entries += [(c['template'], SPRITES[c['template']], c['labels']) for c in competitors]
    ranked = []
    for ident, filename, labels in entries:
        result = match_artwork(gray, 'nodes/node_color/'+filename, pitch,
                               (cx-x0, cy-y0), (.65, .8, .95, 1.1, 1.25, 1.4))
        if 'box' in result:
            x, y, w, h = result['box']
            result['box'] = [(x+x0)/scale, (y+y0)/scale, w/scale, h/scale]
        ranked.append(dict(result, template=ident, labels=labels))
    ranked.sort(key=lambda c:c['score'], reverse=True)
    best = ranked[0]
    rivals = [c for c in ranked if c['labels'] != best['labels'] and 'box' in c]
    other = max((c['score'] for c in rivals), default=-1.)
    margin = best['score']-other
    updated = dict(evidence, fullSpriteReview={'candidates':ranked, 'margin':margin, 'scale':scale,
                   'algorithm':'alpha-weighted ZNCC, six BOSS and non-BOSS competition'})
    if rivals and best['labels'] == ['险路恶敌'] and best['score'] >= .70 and margin >= .10:
        grouped = [best]+[c for c in ranked if c['labels'] != best['labels']]
        updated.update(status='confirmed', labels=best['labels'], score=best['score'],
                       margin=margin, candidates=grouped[:3],
                       algorithm=evidence['algorithm']+' + full-sprite BOSS semantic review')
    return updated
