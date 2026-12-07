"""Evaluate local Markdown after pixel inference, with topology-aligned slots."""
import argparse
import base64
import json
import os
from pathlib import Path
import re
import statistics
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native import paddleocr_recognizer as native


def annotation_construction(text, catalog):
    heading = re.search(r'^#{1,6}\s+([0-6][a-z])(?=_|\s|$)',text,re.M)
    return next((c for c in catalog if heading and c['id']==heading.group(1)),None)


def score_annotation(text, truth, predictions):
    lines = [line.lstrip()[1:].strip().split('、') for line in text.splitlines()
             if line.lstrip().startswith('-')]
    slots, unknown = {}, 0
    if len(lines) != truth['rows']:
        raise ValueError('Annotation row count mismatch')
    for row, values in enumerate(lines, 1):
        nodes = sorted((n for n in truth['nodes'] if n['row']==row),key=lambda n:n['column'])
        if len(nodes) != len(values):
            raise ValueError('Annotation node count mismatch')
        for node,value in zip(nodes,values):
            label = value.replace('*','').replace('~','').strip()
            if label in {'未知节点','unknown','?',''}:
                unknown += 1
                continue
            label = '空节点' if label=='林间空地' else label
            ident = f"node:r{row}c{node['column']}"
            prediction = predictions.get(ident,'<missing>')
            prediction = '空节点' if prediction=='林间空地' else prediction
            slots[ident] = {'truth':label,'prediction':prediction,'correct':label==prediction}
    return slots, unknown


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('directory',type=Path)
    parser.add_argument('--output',type=Path,required=True)
    args = parser.parse_args()
    catalog = json.loads((ROOT/'config/map-constructions.json').read_text(encoding='utf8'))['constructions']
    lexicon = [i['displayName'] for i in json.loads((ROOT/'config/node-recognition.json').read_text(encoding='utf8'))['templates']]
    records = []
    for path in sorted(args.directory.iterdir()):
        if path.suffix.lower() not in {'.png','.jpg','.jpeg'}:
            continue
        encoded = base64.b64encode(path.read_bytes()).decode('ascii')
        start = time.perf_counter()
        result = native.process({'imageDataUrl':encoded,'normalizeFrame':True,
                                 'recognizeConstruction':True,'autoNodeSemantics':True,
                                 'constructionCatalog':catalog,'nodeLexicon':lexicon})
        elapsed = (time.perf_counter()-start)*1000
        record = {'image':path.name,'prediction':result.get('autoConstructionId'),
                  'elapsedMs':elapsed,'results':result['results'],'stages':result['timings'],
                  'bosses':result['bosses'],'scored':False}
        # Gold is consulted only now; unknown labels are not known negative nodes.
        annotation = path.with_suffix('.md')
        if annotation.exists():
            text = annotation.read_text(encoding='utf8')
            truth = annotation_construction(text,catalog)
            if truth:
                predictions = {i['id']:i['text'] for i in result['results']}
                slots, unknown = score_annotation(text,truth,predictions)
                record.update(scored=True,truthConstruction=truth['id'],
                              constructionCorrect=record['prediction']==truth['id'],
                              slots=slots,unknownTruth=unknown)
        records.append(record)
    scored = [r for r in records if r['scored']]
    slots = [s for r in scored for s in r['slots'].values()]
    times = sorted(r['elapsedMs'] for r in records)
    metrics = {'constructionHits':sum(r['constructionCorrect'] for r in scored),
               'constructionCases':len(scored),'nodeHits':sum(s['correct'] for s in slots),
               'nodeCases':len(slots),'nodeAccuracy':sum(s['correct'] for s in slots)/len(slots) if slots else None,
               'unknownTruthExcluded':sum(r['unknownTruth'] for r in scored)}
    report = {'configuration':{'bossSemanticReview':os.environ.get('LCB_BOSS_SEMANTIC_REVIEW','1'),
                               'ocrSuffixReview':os.environ.get('LCB_OCR_SUFFIX_REVIEW','1'),
                               'bossReviewScale':os.environ.get('LCB_BOSS_REVIEW_SCALE','80')},
              'sampleCount':len(records),'metrics':metrics,
              'timing':{'meanMs':statistics.mean(times) if times else None,
                        'p50Ms':statistics.median(times) if times else None,
                        'p95Ms':times[round((len(times)-1)*.95)] if times else None},'records':records}
    args.output.parent.mkdir(parents=True,exist_ok=True)
    args.output.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf8')
    print(json.dumps({k:v for k,v in report.items() if k!='records'},ensure_ascii=False))


if __name__=='__main__':
    main()
