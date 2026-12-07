"""Post-inference paired slot audit; never called by a recognizer."""
import argparse
from collections import Counter
import json
import math
from pathlib import Path


def compare(before, after):
    for key in ('augmentation','inputMode'):
        if before['configuration'].get(key) != after['configuration'].get(key):
            raise ValueError('Incompatible report '+key)
    left = {r['recordId']:r for r in before['records']}
    right = {r['recordId']:r for r in after['records']}
    if len(left)!=len(before['records']) or len(right)!=len(after['records']):
        raise ValueError('Duplicate record IDs are not comparable')
    if set(left) != set(right):
        raise ValueError('Reports must contain the same record IDs')
    counts = Counter()
    changes = []
    construction_changes = []
    predicted_count_changes = []
    registration_changes = []
    ambiguity_changes = []
    top3_changes = []
    attribute_changes = {'boss': [], 'core': []}
    for ident,a in left.items():
        b = right[ident]
        if a.get('dataset') != b.get('dataset'):
            raise ValueError('Record datasets differ')
        for key, changed in attribute_changes.items():
            if a.get(key) != b.get(key):
                changed.append({'recordId': ident, 'before': a.get(key), 'after': b.get(key)})
        if a.get('prediction') != b.get('prediction'):
            construction_changes.append({'recordId':ident,'before':a.get('prediction'),'after':b.get('prediction')})
        if a.get('top3') != b.get('top3'):
            top3_changes.append({'recordId':ident,'before':a.get('top3'),'after':b.get('top3')})
        best_a, best_b = (a.get('top3') or [{}])[0], (b.get('top3') or [{}])[0]
        seed_a, seed_b = best_a.get('gridSeed'), best_b.get('gridSeed')
        same_seed = seed_a == seed_b
        if seed_a is not None and seed_b is not None and len(seed_a) == len(seed_b):
            same_seed = all(math.isclose(x,y,rel_tol=0,abs_tol=1e-6) for x,y in zip(seed_a,seed_b))
        if not same_seed:
            registration_changes.append({'recordId':ident,'before':seed_a,'after':seed_b})
        if best_a.get('ambiguous') != best_b.get('ambiguous'):
            ambiguity_changes.append({'recordId':ident,'before':best_a.get('ambiguous'),
                                       'after':best_b.get('ambiguous')})
        if a.get('nodes',{}).get('predicted') != b.get('nodes',{}).get('predicted'):
            predicted_count_changes.append({'recordId':ident,'before':a.get('nodes',{}).get('predicted'),
                                            'after':b.get('nodes',{}).get('predicted')})
        if not a.get('nodes') and not b.get('nodes'):
            continue
        slots_a = a.get('nodes',{}).get('slotPredictions')
        slots_b = b.get('nodes',{}).get('slotPredictions')
        if slots_a is None or slots_b is None:
            raise ValueError('Missing slot predictions; rerun both reports with current evaluator')
        if set(slots_a) != set(slots_b):
            raise ValueError('Ground-truth slot sets differ')
        for slot,sa in slots_a.items():
            sb = slots_b[slot]
            if sa['truth'] != sb['truth']:
                raise ValueError('Ground-truth labels differ')
            p,q,t = sa['prediction'],sb['prediction'],sa['truth']
            category = ('same-correct' if p==q==t else 'same-wrong' if p==q else
                        'recovered' if q==t else 'regressed' if p==t else 'changed-still-wrong')
            counts[category] += 1
            if p != q:
                changes.append({'recordId':ident,'slot':slot,'truth':t,'before':p,'after':q,'change':category})
    return {'counts':dict(counts),'changes':changes,'constructionChanges':construction_changes,
            'registrationChanges':registration_changes,'ambiguityChanges':ambiguity_changes,
            'top3Changes':top3_changes,
            'bossChanges':attribute_changes['boss'],'coreChanges':attribute_changes['core'],
            'predictedCountChanges':predicted_count_changes,'timingBefore':before['timing'],
            'timingAfter':after['timing'],'configurationBefore':before['configuration'],
            'configurationAfter':after['configuration'],
            'configHashesBefore':before.get('configHashes'), 'configHashesAfter':after.get('configHashes')}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('before',type=Path)
    parser.add_argument('after',type=Path)
    parser.add_argument('--output',type=Path,required=True)
    args = parser.parse_args()
    result = compare(json.loads(args.before.read_text(encoding='utf8')),
                     json.loads(args.after.read_text(encoding='utf8')))
    args.output.parent.mkdir(parents=True,exist_ok=True)
    args.output.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf8')
    print(json.dumps({k:v for k,v in result.items() if k!='changes'},ensure_ascii=False,indent=2))
