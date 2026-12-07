"""Summarize completed reports, keeping dataset provenance and timings separate."""
import argparse
from collections import Counter
import json
from pathlib import Path
import statistics

ROOT=Path(__file__).resolve().parents[1]

if __name__ == '__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--tag',default='task113-final')
    args=parser.parse_args()
    summary={}
    for path in sorted((ROOT.parent/'outputs').glob(args.tag+'-*.json')):
        if path.stem.removeprefix(args.tag+'-') not in {'reviewed-full','complex','ideal','none','letterbox','lowres','dim','occlusion'}:
            continue
        report=json.loads(path.read_text(encoding='utf8'))
        if not report.get('records') or not report.get('metrics'):
            continue
        records=report['records']
        value={'sampleCount':report['sampleCount'],'metrics':report['metrics'],'timing':report['timing'],
               'pipelineTiming':report.get('pipelineTiming'),
               'configuration':report['configuration'],'sourceHashes':report.get('sourceHashes'),
               'configHashes':report.get('configHashes')}
        value['stageMeanMs']={key:statistics.mean(x.get('stages',{}).get(key,0) for x in records)
                              for key in records[0].get('stages',{})}
        core=[r['core'] for r in records if r.get('core')]
        if core:
            value['coreGroups']={}
            for kind in sorted({r['kind'] for r in core}):
                scored=[r for r in core if r['kind']==kind and r['eligible']]
                hits=sum(bool(r['correct']) for r in scored)
                accepted=sum(r['predicted'] is not None for r in scored)
                value['coreGroups'][kind]={'hits':hits,'cases':len(scored),'accuracy':hits/len(scored) if scored else None,
                                          'accepted':accepted,'wrongAccepted':accepted-hits,
                                          'acceptedAccuracy':hits/accepted if accepted else None,
                                          'rejected':sum(r['predicted'] is None for r in scored)}
        confusion=Counter()
        for record in records:
            confusion.update({k:v for k,v in record.get('nodes',{}).get('confusion',{}).items()
                              if k.split(' => ')[0]!=k.split(' => ')[1]})
        value['topNodeErrors']=confusion.most_common(12)
        summary[path.stem]=value
    destination=ROOT.parent/'outputs'/f'{args.tag}-summary.json'
    destination.write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding='utf8')
    for key,value in summary.items():
        print(key,json.dumps({k:value[k] for k in ('sampleCount','metrics','timing')},ensure_ascii=False))
