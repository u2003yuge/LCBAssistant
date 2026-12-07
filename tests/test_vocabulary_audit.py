import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('vocabulary_audit',Path(__file__).resolve().parents[1]/'tools/audit-node-vocabulary.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class VocabularyAuditTests(unittest.TestCase):
    def test_counts_missing_classes_without_treating_rejection_as_success(self):
        report = {'records':[{'recordId':'one','nodes':{'slotPredictions':{
            'a':{'truth':'作战','prediction':'作战'},
            'b':{'truth':'狭路相逢','prediction':'未知节点'},
            'c':{'truth':'狭路相逢','prediction':'<missing>'}}}}]}
        result = module.audit(report,{'templates':[{'displayName':'作战'}]})
        self.assertEqual(result['uncoveredExpectedSlots'],2)
        row = result['unsupportedLabels'][0]
        self.assertEqual((row['correct'],row['rejected'],row['missing'],row['accuracy']),(0,1,1,0))
        self.assertEqual(report['records'][0]['nodes']['slotPredictions']['b']['prediction'],'未知节点')

    def test_duplicate_records_and_legacy_reports_rejected(self):
        record = {'recordId':'one','nodes':{'expected':1}}
        for records in ([record],[{'recordId':'one'},{'recordId':'one'}]):
            with self.assertRaises(ValueError):
                module.audit({'records':records},{'templates':[]})
