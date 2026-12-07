import sys
from pathlib import Path
import unittest
from unittest.mock import patch

import cv2
import numpy as np

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from recognition.native.node_attributes import (BOSSES, artwork, recognize_bosses, recognize_core,
    cached_scaled_artwork, match_artwork, masked_zncc, match_prepared, prepare_zncc)
from recognition.native.video_frame_gate import VideoFrameGate


class AttributeTests(unittest.TestCase):
    def test_template_cache_separates_ring_geometry(self):
        path='area_tiles_128/weather_eye_main.png'
        original=cached_scaled_artwork(path,120,True,.22)
        outer=cached_scaled_artwork(path,120,True,.28)
        self.assertIsNot(original,outer)
        self.assertGreater(original[1],outer[1])
        self.assertIs(original,cached_scaled_artwork(path,120,True,.22))

    def test_ring_review_requires_consensus_and_preserves_confirmed_result(self):
        scene = np.full((240,320,3),40,np.uint8)
        centers = {'node:r1c1':(100,100),'node:r1c2':(200,100)}
        for scores, expected, reviewed in (
                ((.3,.29,.32,.20),'node:r1c1',True),
                ((.3,.29,.20,.32),None,True),
                ((.3,.29,.22,.21),None,True),
                ((.4,.2,.1,.8),'node:r1c1',False)):
            def match(_image,_artwork,_pitch,center,_factors,**kwargs):
                index=(2 if kwargs['inner']==.28 else 0)+(center[0]==200)
                return {'score':scores[index],'box':[0,0,20,20]}
            with patch.dict('os.environ',{'LCB_CORE_RING_REVIEW':'consensus','LCB_ATTRIBUTE_WORKERS':'1'}), patch(
                    'recognition.native.node_attributes.match_artwork',side_effect=match):
                result=recognize_core(scene,centers,100)
            self.assertEqual(result['nodeId'],expected)
            self.assertEqual('ringReview' in result,reviewed)
            if reviewed and expected:
                self.assertEqual(result['score'],scores[2])
                self.assertEqual(result['primaryEvidence']['score'],scores[0])

    def test_prepared_zncc_matches_original_formula(self):
        rng = np.random.default_rng(113)
        image = rng.normal(100, 25, (48, 56)).astype(np.float32)
        template = rng.normal(110, 35, (24, 26)).astype(np.float32)
        mask = rng.uniform(0, 1, template.shape).astype(np.float32)
        weight = float(mask.sum())
        centered = template-float(np.sum(template*mask)/weight)
        numerator = cv2.matchTemplate(image, centered*mask, cv2.TM_CCORR)
        sums = cv2.matchTemplate(image, mask, cv2.TM_CCORR)
        squares = cv2.matchTemplate(image*image, mask, cv2.TM_CCORR)
        variance = np.maximum(0, squares-sums*sums/weight)
        denominator = np.sqrt(variance*float(np.sum(centered*centered*mask)))
        expected = np.clip(np.divide(numerator, denominator, out=np.full_like(numerator, -1),
                                    where=denominator > 1e-5), -1, 1)
        np.testing.assert_array_equal(expected, match_prepared(image, prepare_zncc(template, mask)))
        np.testing.assert_array_equal(expected, masked_zncc(image, template, mask))

    def test_cached_artwork_equivalent_and_does_not_cache_scene(self):
        relative = 'area_tiles_128/weather_eye_main.png'
        rng = np.random.default_rng(44)
        image = rng.uniform(0, 255, (240, 300)).astype(np.float32)
        for annular in (False, True):
            arguments = (90, (150, 120), (1.1, 1.3, 1.5))
            reference = match_artwork(image, artwork(relative), *arguments, annular=annular)
            with patch.dict('os.environ', {'LCB_ATTRIBUTE_TEMPLATE_CACHE': '1'}):
                cached = match_artwork(image, relative, *arguments, annular=annular)
            with patch.dict('os.environ', {'LCB_ATTRIBUTE_TEMPLATE_CACHE': '0'}):
                uncached = match_artwork(image, relative, *arguments, annular=annular)
            self.assertEqual(reference, cached)
            self.assertEqual(reference, uncached)
            changed = match_artwork(np.zeros_like(image), relative, *arguments, annular=annular)
            self.assertNotEqual(reference, changed)
        self.assertEqual(cached_scaled_artwork.cache_info().maxsize, 128)

    def test_prepared_zncc_handles_empty_mask_and_small_image(self):
        template = np.ones((10, 12), np.float32)
        self.assertIsNone(masked_zncc(template, template, np.zeros_like(template)))
        self.assertIsNone(masked_zncc(template[:5], template, np.ones_like(template)))

    def test_all_six_shipped_boss_templates_in_synthetic_composites(self):
        for ident,filename in BOSSES.items():
            sprite = cv2.resize(artwork('nodes/node_color/'+filename),(96,96),interpolation=cv2.INTER_AREA)
            alpha = sprite[:,:,3:4].astype(np.float32)/255
            image = np.full((300,300,3),40,np.uint8)
            image[102:198,102:198] = (sprite[:,:,:3]*alpha+40*(1-alpha)).astype(np.uint8)
            results = [{'id':'node:r1c1','text':'险路恶敌'}]
            match = recognize_bosses(image,results,{'node:r1c1':(150,150)},101)[0]
            self.assertEqual(match['bossId'],ident,match)

    def test_video_gate_refreshes_on_resize_and_never_emits_movement(self):
        gate=VideoFrameGate()
        frame=np.full((720,1280,3),30,np.uint8)
        self.assertEqual(gate.inspect(frame,0)['mode'],'full')
        stable=gate.inspect(frame,.03)
        self.assertFalse(stable['mayEmitMovement'])
        self.assertTrue(stable['mustReadDynamicFields'])
        self.assertEqual(stable['mode'],'dynamic-and-changed-rois')
        self.assertEqual(gate.inspect(frame,1.1)['mode'],'full')
        self.assertEqual(gate.inspect(frame[:600],1.2)['mode'],'full')


if __name__ == '__main__':
    unittest.main()
