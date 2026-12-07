import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('local_pixels',
    Path(__file__).resolve().parents[1]/'tools/evaluate-local-pixel-samples.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class LocalPixelEvaluationTests(unittest.TestCase):
    def test_heading_suffix_is_annotation_not_runtime_filename(self):
        catalog = [{'id':'3j'},{'id':'2b'}]
        self.assertEqual(module.annotation_construction('## 3j_11',catalog),catalog[0])
        self.assertEqual(module.annotation_construction('# 2b_1\n',catalog),catalog[1])
        self.assertIsNone(module.annotation_construction('## 3junk',catalog))

    def test_nonconsecutive_columns_and_unknown_gold(self):
        truth = {'rows':1,'nodes':[{'row':1,'column':7},{'row':1,'column':2},{'row':1,'column':4}]}
        slots, unknown = module.score_annotation('- **作战**、~~紧急作战~~、未知节点',truth,
                                                 {'node:r1c2':'作战','node:r1c4':'空节点'})
        self.assertEqual(list(slots),['node:r1c2','node:r1c4'])
        self.assertEqual(unknown,1)
        self.assertTrue(slots['node:r1c2']['correct'])
        self.assertFalse(slots['node:r1c4']['correct'])

    def test_missing_slot_wrong_and_empty_alias_equal(self):
        truth = {'rows':1,'nodes':[{'row':1,'column':2},{'row':1,'column':4}]}
        slots,_ = module.score_annotation('- 作战、空节点',truth,{'node:r1c4':'林间空地'})
        self.assertFalse(slots['node:r1c2']['correct'])
        self.assertEqual(slots['node:r1c2']['prediction'],'<missing>')
        self.assertTrue(slots['node:r1c4']['correct'])

    def test_malformed_annotation_rejected(self):
        truth = {'rows':1,'nodes':[{'row':1,'column':2}]}
        for text in ('# title','- 作战、空节点'):
            with self.assertRaises(ValueError):
                module.score_annotation(text,truth,{})


if __name__=='__main__':
    unittest.main()
