import copy
import json
from pathlib import Path
import unittest
from unittest.mock import patch

import numpy as np

from recognition.native.floor_title_recognizer import (
    FLOOR_TITLES, fuse_floor_evidence, recognize_floor_title, title_region)
from recognition.native.map_registration import seed_candidates, model_has_full_seed

ROOT = Path(__file__).resolve().parents[1]


class FloorTitleTests(unittest.TestCase):
    def test_dictionary_matches_shipped_titles(self):
        config = json.loads((ROOT/'config/floor-recognition.json').read_text(encoding='utf8'))
        self.assertEqual(FLOOR_TITLES, {x['id']:x['name'] for x in config['templates']})

    def test_region_follows_content_padding(self):
        frame = np.zeros((900,1500,3),np.uint8)
        self.assertEqual(title_region(frame,[100,80,1280,720]),[548,80,384,37])

    def recognize(self, raw, confidence, image=None):
        image = np.zeros((720,1280,3),np.uint8) if image is None else image
        def recognize_batch(crops,max_width):
            self.assertEqual(len(crops),1)
            self.assertEqual(max_width,192)
            return [(raw,confidence)]
        return recognize_floor_title(image,recognize_batch,lambda crop, _:crop,[0,0,1280,720])

    def test_requires_complete_title_and_reliable_ocr(self):
        for raw, confidence in [('血色空脉',.79),('III',.99),('血色',.99),
                                ('血色空脉',float('nan')),('',.99)]:
            self.assertEqual(self.recognize(raw,confidence)['status'],'unknown')
        self.assertEqual(self.recognize('III 血色空脉',.99)['floor'],3)

    def test_title_component_excludes_separate_badge(self):
        image = np.zeros((720,1280,3),np.uint8)
        image[10:25,470:510] = 255
        for start in range(585,690,18):
            image[10:25,start:start+13] = 255
        evidence = self.recognize('血色空脉',.99,image)
        self.assertIsNotNone(evidence['box'])
        self.assertGreater(evidence['box'][0],570)
        self.assertEqual(evidence['floor'],3)

    def ranking(self):
        return {'candidates':[{'id':'2a','floor':2,'score':.9},
                              {'id':'4a','floor':4,'score':.85}], 'algorithm':'geometry'}

    def test_unknown_floor_preserves_geometry_without_mutation(self):
        ranking = self.ranking()
        before = copy.deepcopy(ranking)
        result = fuse_floor_evidence(ranking,{'status':'unknown'})
        self.assertFalse(result['floorApplied'])
        self.assertEqual(result['candidates'],before['candidates'])
        self.assertEqual(ranking,before)

    def test_title_reranks_but_retains_geometry_and_visibility_rejection(self):
        ranking = self.ranking()
        ranking['candidates'][1]['visibleFraction'] = .6
        result = fuse_floor_evidence(ranking,{'status':'confirmed','floor':4})
        best = result['candidates'][0]
        self.assertEqual(best['id'],'4a')
        self.assertEqual(best['geometryScore'],.85)
        self.assertEqual(result['geometryTop1'],'2a')
        self.assertTrue(best['ambiguous'])

    def test_strong_geometry_floor_conflict_remains_ambiguous(self):
        ranking = self.ranking()
        ranking['candidates'][1]['score'] = .2
        best = fuse_floor_evidence(ranking,{'status':'confirmed','floor':4})['candidates'][0]
        self.assertEqual(best['id'],'2a')
        self.assertTrue(best['floorConflict'])
        self.assertTrue(best['ambiguous'])

    def test_title_outside_catalog_rejects_geometric_guess(self):
        result = fuse_floor_evidence(self.ranking(),{'status':'confirmed','floor':0})
        self.assertTrue(result['unsupportedFloor'])
        self.assertFalse(result['floorApplied'])
        self.assertEqual(result['candidates'][0]['id'],'2a')
        self.assertTrue(result['candidates'][0]['ambiguous'])

    def test_scale_proposals_retain_partial_grid_alongside_half_pitch(self):
        models = [{'origin':[160,340],'step':172}, {'origin':[160,340],'step':86}]
        anchors = [{'center':[160,340],'score':.9}, {'center':[332,340],'score':.9},
                   {'center':[504,512],'score':.9}, {'center':[676,168],'score':.9}]
        with patch.dict('os.environ',{'LCB_PARTIAL_MULTI_SCALE':'0'}):
            old = seed_candidates(models,5,6,(280,140,101,101),anchors,partial='auto')
            new = seed_candidates(models,5,6,(280,140,101,101),anchors,partial='auto',retain_scales=True)
        self.assertFalse(any(seed[2]==172 for seed in old))
        self.assertTrue(any(seed[2]==172 for seed in new))
        self.assertTrue(any(seed[2]==86 for seed in new))

    def test_seed_support_ties_not_pruned_by_order(self):
        models = [{'origin':[600,300],'step':100}]
        anchors = [{'center':[600,300],'score':1}, {'center':[700,300],'score':1},
                   {'center':[600,400],'score':1}]
        with patch.dict('os.environ',{'LCB_GRID_SEED_TIES':'0'}):
            old = seed_candidates(models,4,6,(400,200,100,100),anchors)
        with patch.dict('os.environ',{'LCB_GRID_SEED_TIES':'1'}):
            new = seed_candidates(models,4,6,(400,200,100,100),anchors)
        self.assertEqual(len(old),4)
        self.assertGreater(len(new),4)
        self.assertTrue(all(seed in new for seed in old))

    def test_full_seed_feasibility_checks_phase_not_just_size(self):
        self.assertTrue(model_has_full_seed({'origin':[300,70],'step':100},5,6))
        self.assertFalse(model_has_full_seed({'origin':[300,170],'step':128},5,6))
        self.assertFalse(model_has_full_seed({'origin':[300,170],'step':173},5,6))

    def test_complete_scales_share_pruning_without_partial_expansion(self):
        models = [{'origin':[600,300],'step':100}, {'origin':[600,300],'step':80}]
        anchors = [{'center':[600,300],'score':.9}, {'center':[700,300],'score':.9},
                   {'center':[600,400],'score':.9}]
        with patch.dict('os.environ',{'LCB_SCALE_EXPANSION':'needed','LCB_PARTIAL_MULTI_SCALE':'0'}):
            base = seed_candidates(models,4,6,(400,200,100,100),anchors,partial='auto')
            expanded = seed_candidates(models,4,6,(400,200,100,100),anchors,partial='auto',retain_scales=True)
        self.assertEqual(expanded,base)
        with patch.dict('os.environ',{'LCB_SCALE_EXPANSION':'all','LCB_PARTIAL_MULTI_SCALE':'0'}):
            old = seed_candidates(models,4,6,(400,200,100,100),anchors,partial='auto',retain_scales=True)
        self.assertGreater(len(old),len(expanded))


if __name__ == '__main__':
    unittest.main()
