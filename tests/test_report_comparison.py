import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('paired_report',
    Path(__file__).resolve().parents[1]/'tools/compare-recognition-reports.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def report(values):
    return {'configuration':{'augmentation':'none','inputMode':'source'},'timing':{},
            'records':[{'recordId':'example','nodes':{'slotPredictions':{
                str(i):{'truth':'a','prediction':v} for i,v in enumerate(values)}}}]}


class ReportTests(unittest.TestCase):
    def test_top3_score_changes_are_visible_with_identical_winner(self):
        before, after = report(['a']), report(['a'])
        before['records'][0]['top3'] = [{'id':'3j','score':.9}, {'id':'3f','score':.7}]
        after['records'][0]['top3'] = [{'id':'3j','score':.9}, {'id':'3f','score':.8}]
        result = module.compare(before, after)
        self.assertEqual(result['constructionChanges'], [])
        self.assertEqual(len(result['top3Changes']), 1)

    def test_attribute_changes_are_not_hidden_by_equal_node_labels(self):
        before, after = report(['a']), report(['a'])
        before['records'][0].update(boss={'hits': 1}, core={'predicted': [2, 3]})
        after['records'][0].update(boss={'hits': 0}, core={'predicted': None})
        result = module.compare(before, after)
        self.assertEqual(result['changes'], [])
        self.assertEqual(len(result['bossChanges']), 1)
        self.assertEqual(len(result['coreChanges']), 1)

    def test_equal_labels_do_not_hide_different_grid_or_ambiguity(self):
        before, after = report(['a']), report(['a'])
        before['records'][0]['top3'] = [{'gridSeed':[100,200,80,80],'ambiguous':False}]
        after['records'][0]['top3'] = [{'gridSeed':[180,200,80,80],'ambiguous':True}]
        result = module.compare(before,after)
        self.assertEqual(result['counts'],{'same-correct':1})
        self.assertEqual(len(result['registrationChanges']),1)
        self.assertEqual(len(result['ambiguityChanges']),1)
        after['records'][0]['top3'][0]['gridSeed'] = [100+1e-9,200,80,80]
        self.assertEqual(module.compare(before,after)['registrationChanges'],[])

    def test_changed_vocab_hash_is_preserved_in_comparison(self):
        before,after = report(['a']),report(['a'])
        before['configHashes'] = {'node-recognition.json':'old'}
        after['configHashes'] = {'node-recognition.json':'new'}
        result = module.compare(before,after)
        self.assertEqual(result['configHashesBefore'],before['configHashes'])
        self.assertEqual(result['configHashesAfter'],after['configHashes'])

    def test_equal_hits_do_not_hide_swapped_wrong_slots(self):
        result = module.compare(report(['a','b','a','b','b']),report(['b','a','a','c','b']))
        self.assertEqual(result['counts'],{'regressed':1,'recovered':1,
            'same-correct':1,'changed-still-wrong':1,'same-wrong':1})
        self.assertEqual(len(result['changes']),3)

    def test_mismatched_inputs_and_missing_slot_records_rejected(self):
        base = report(['a'])
        other = report(['a'])
        other['configuration']['augmentation']='dim'
        with self.assertRaises(ValueError):
            module.compare(base,other)
        other = report(['a'])
        del other['records'][0]['nodes']['slotPredictions']
        with self.assertRaises(ValueError):
            module.compare(base,other)

    def test_extra_predictions_and_construction_changes_are_reported(self):
        a,b = report(['a']),report(['a'])
        a['records'][0].update(prediction='3j')
        b['records'][0].update(prediction='4a')
        a['records'][0]['nodes']['predicted']=1
        b['records'][0]['nodes']['predicted']=2
        result = module.compare(a,b)
        self.assertEqual(len(result['constructionChanges']),1)
        self.assertEqual(len(result['predictedCountChanges']),1)
        b['records'].append(b['records'][0])
        with self.assertRaises(ValueError):
            module.compare(a,b)


if __name__ == '__main__':
    unittest.main()
