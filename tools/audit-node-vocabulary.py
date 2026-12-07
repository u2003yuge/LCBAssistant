"""Audit completed evaluation reports, never imported by inference."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]


def audit(report, config):
    known = {item['displayName'] for item in config['templates']}
    counts = {}
    ids = set()
    for record in report['records']:
        ident = record['recordId']
        if ident in ids:
            raise ValueError('Duplicate record ID')
        ids.add(ident)
        nodes = record.get('nodes')
        if not nodes:
            continue
        if 'slotPredictions' not in nodes:
            raise ValueError('Report lacks per-slot predictions')
        for slot in nodes['slotPredictions'].values():
            label = slot['truth']
            row = counts.setdefault(label, Counter())
            row['expected'] += 1
            row['correct'] += slot['prediction'] == label
            row['rejected'] += slot['prediction'] == '未知节点'
            row['missing'] += slot['prediction'] == '<missing>'
    classes = [{'label': label, **dict(row), 'inVocabulary': label in known,
                'accuracy': row['correct']/row['expected']} for label,row in sorted(counts.items())]
    return {'scope': 'post-inference expected-slot class coverage; not precision',
            'classes': classes, 'unsupportedLabels': [r for r in classes if not r['inVocabulary']],
            'uncoveredExpectedSlots': sum(r['expected'] for r in classes if not r['inVocabulary']),
            'notes': ['This audit does not modify the runtime vocabulary or rerun inference.',
                      'Extra predicted slots have no truth class here; use the evaluator for full precision/F1.']}


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf8')
    parser = argparse.ArgumentParser()
    parser.add_argument('report',type=Path)
    parser.add_argument('--config',type=Path,default=ROOT/'config/node-recognition.json')
    parser.add_argument('--output',type=Path,required=True)
    args = parser.parse_args()
    config_bytes = args.config.read_bytes()
    report = json.loads(args.report.read_text(encoding='utf8'))
    result = audit(report,json.loads(config_bytes))
    result['auditConfigHash'] = hashlib.sha256(config_bytes).hexdigest()
    result['inferenceConfigHash'] = report.get('configHashes',{}).get('node-recognition.json')
    result['sameConfigAsInference'] = (result['auditConfigHash']==result['inferenceConfigHash']
                                     if result['inferenceConfigHash'] else None)
    args.output.parent.mkdir(parents=True,exist_ok=True)
    args.output.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf8')
    print(json.dumps(result,ensure_ascii=False,indent=2))
