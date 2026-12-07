"""Recompute metrics from completed confusion counts without rerunning inference."""
import argparse
import copy
import json
from pathlib import Path


def canonical(text):
    return '林间空地' if text in {'空节点', '林间空地'} else text


def rescore(report):
    result = copy.deepcopy(report)
    records = [r for r in result['records'] if r.get('nodes')]
    for record in records:
        nodes = record['nodes']
        nodes['hits'] = sum(count for pair, count in nodes['confusion'].items()
                            if len(parts := pair.split(' => ')) == 2 and canonical(parts[0]) == canonical(parts[1]))
        nodes.update(tp=nodes['hits'], fp=nodes['predicted']-nodes['hits'], fn=nodes['expected']-nodes['hits'])
        nodes['exact'] = nodes['hits'] == nodes['expected'] == nodes['predicted']
    hits = sum(r['nodes']['hits'] for r in records)
    expected = sum(r['nodes']['expected'] for r in records)
    predicted = sum(r['nodes']['predicted'] for r in records)
    conditional = [r for r in records if r.get('constructionCorrect')]
    metrics = result['metrics']
    metrics.update(nodeHits=hits, nodeExpected=expected, nodePredicted=predicted,
                   nodeAccuracy=hits/max(1, expected), nodePrecision=hits/max(1, predicted),
                   nodeRecall=hits/max(1, expected), nodeF1=2*hits/max(1, predicted+expected),
                   conditionalNodeF1=2*sum(r['nodes']['hits'] for r in conditional)/max(1, sum(r['nodes']['expected']+r['nodes']['predicted'] for r in conditional)),
                   exactNodeMapAccuracy=sum(r['nodes']['exact'] for r in records)/max(1, len(records)))
    result['notes'] = ['Rescored completed predictions; no inference or new timing measurement.',
                       '空节点 = 林间空地; wrong classes count as one FP and one FN.']
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('report', type=Path)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    result = rescore(json.loads(args.report.read_text(encoding='utf8')))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf8')
    print(json.dumps(result['metrics'], indent=2))
