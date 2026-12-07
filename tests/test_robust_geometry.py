import sys
from pathlib import Path
import unittest
from unittest.mock import patch

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from recognition.native.frame_geometry import normalize_capture, source_crop, content_bounds
from recognition.native.map_registration import lattice_models, seed_candidates, empty_anchors, empty_templates
from recognition.native.node_attributes import masked_zncc
from recognition.native.canny_construction_recognizer import registered_geometry, geometry_cache, SEARCH_ROI, geometry_gray, chroma_channels, gray_percentiles


class RobustGeometryTests(unittest.TestCase):
    def test_histogram_percentiles_and_lut_match_numpy_reference(self):
        rng = np.random.default_rng(12)
        for shape in ((3,7),(180,320),(560,1248)):
            gray = rng.integers(0,256,shape,dtype=np.uint8)
            expected = np.percentile(gray,(0,2,50,90,98,100))
            np.testing.assert_allclose(gray_percentiles(gray,(0,2,50,90,98,100)),expected)
            low, high = np.percentile(gray,(2,98))
            reference = np.clip((gray.astype(np.float32)-low)*255./(high-low),0,255).astype(np.uint8)
            with patch.dict('os.environ', {'LCB_GEOMETRY_CONTRAST':'percentile'}):
                actual = geometry_gray(cv2.cvtColor(gray,cv2.COLOR_GRAY2BGR))
            np.testing.assert_array_equal(actual,reference)

    def test_geometry_contrast_is_stable_under_brightness_and_does_not_mutate_color(self):
        rng = np.random.default_rng(11)
        source = rng.integers(25,180,(180,320,3),dtype=np.uint8)
        original = source.copy()
        dim = np.clip(source.astype(np.float32)*.6+12,0,255).astype(np.uint8)
        with patch.dict('os.environ', {'LCB_GEOMETRY_CONTRAST':'percentile'}):
            a,b = geometry_gray(source),geometry_gray(dim)
            self.assertLess(float(np.mean(np.abs(a.astype(float)-b))),3)
            flat = np.full((30,40,3),24,np.uint8)
            np.testing.assert_array_equal(geometry_gray(flat),flat[:,:,0])
        np.testing.assert_array_equal(source,original)

    def test_lab_chroma_can_exclude_lightness(self):
        lab = np.full((10,10,3),128,np.uint8)
        lab[:,:,0] = 32
        with patch.dict('os.environ', {'LCB_LAB_CHROMA':'ab'}):
            self.assertTrue(np.all(chroma_channels(lab)==128))

    def test_parallel_anchor_scan_matches_serial(self):
        scene = np.zeros((720,1280,3),np.uint8)
        for i, template in enumerate(empty_templates()):
            size = template.shape[0]
            scene[180:180+size,200+i*120:200+i*120+size] = cv2.cvtColor(template,cv2.COLOR_GRAY2BGR)
        with patch.dict('os.environ', {'LCB_ANCHOR_WORKERS':'1'}):
            serial = empty_anchors(scene)
        with patch.dict('os.environ', {'LCB_ANCHOR_WORKERS':'4'}):
            parallel = empty_anchors(scene)
        self.assertTrue(serial)
        self.assertEqual(serial,parallel)

    def test_fast_border_scan_matches_pixel_reference(self):
        rng = np.random.default_rng(7)
        for shape in ((300,750,3),(720,1280,3),(900,1600,3)):
            scene = rng.integers(0,20,shape,dtype=np.uint8)
            scene[:33] = 0
            scene[:,:42] = 10
            scene[-17:] = 0
            scene[:,-67:] = 0
            active = np.max(scene,axis=2)>10
            rows = np.flatnonzero(np.mean(active,axis=1)>.015)
            cols = np.flatnonzero(np.mean(active,axis=0)>.015)
            expected = (int(cols[0]),int(rows[0]),int(cols[-1]-cols[0]+1),int(rows[-1]-rows[0]+1))
            self.assertEqual(content_bounds(scene),expected)

    def test_source_crop_maps_padding_scale_and_local_bounds(self):
        source = np.arange(80*100*3).reshape(80,100,3)
        crop, bounds = source_crop(source, {'x':10,'y':20,'width':20,'height':16},
                                   [[2,0,-10],[0,2,-20]], [2,3,10,12])
        self.assertEqual(bounds, [14,26,30,44])
        np.testing.assert_array_equal(crop,source[26:44,14:30])

    def test_source_crop_clips_without_wrapping_negative_coordinates(self):
        source = np.zeros((30,40,3),np.uint8)
        crop, bounds = source_crop(source, {'x':-5,'y':-4,'width':80,'height':90},
                                   [[1,0,0],[0,1,0]])
        self.assertEqual(bounds,[0,0,40,30])
        self.assertEqual(crop.shape,source.shape)
        with self.assertRaises(ValueError):
            source_crop(source, {'x':0,'y':0,'width':2,'height':2}, [[1,.1,0],[0,1,0]])

    def test_padding_is_removed_without_losing_visible_content(self):
        rng = np.random.default_rng(1)
        source = rng.integers(15,240,(300,750,3),dtype=np.uint8)
        padded = cv2.copyMakeBorder(source,80,30,50,120,cv2.BORDER_CONSTANT)
        a, _ = normalize_capture(source)
        b, info = normalize_capture(padded)
        np.testing.assert_array_equal(a,b)
        p = np.array([50.,80.,1.])
        q = np.asarray(info['sourceToFrame'])@p
        recovered = np.asarray(info['frameToSource'])@np.r_[q,1.]
        np.testing.assert_allclose(recovered,p[:2],atol=1e-5)

    def test_spacing_is_fitted_at_multiple_scales(self):
        for step in (48.3,82.4,143.8,225.6):
            anchors = [{'center':[110+c*step,80+r*step], 'score':.9,'size':step/6}
                       for r,c in ((0,0),(0,2),(1,1),(2,3),(3,2))]
            models = lattice_models(anchors)
            self.assertTrue(any(abs(m['step']-step)<1 for m in models), (step,models))

    def test_partial_grid_candidates_can_extend_outside_frame(self):
        models = [{'origin':[400,120],'step':173}]
        anchors = [{'center':[400+c*173,120+r*173],'score':.9} for r,c in ((0,0),(1,1),(2,2))]
        candidates = seed_candidates(models,5,6,(1,1,101,101),anchors,partial='auto')
        self.assertTrue(any(s[1]<65 or s[1]+4*s[3]>580 for s in candidates))

    def test_vectorized_road_sampling_matches_reference(self):
        seed = (300.,145.,101.,101.)
        a = registered_geometry(5,7,seed,SEARCH_ROI)
        b = geometry_cache(4,seeds={'5x7':seed},roi=SEARCH_ROI)
        np.testing.assert_array_equal(a['cellBounds'],b['cellBounds'])
        np.testing.assert_array_equal(a['roadX'],b['roadX'])
        np.testing.assert_array_equal(a['roadY'],b['roadY'])

    def test_alpha_zncc_ignores_transparent_pixels_and_brightness(self):
        rng = np.random.default_rng(2)
        t = rng.uniform(10,100,(15,17)).astype(np.float32)
        mask = np.zeros_like(t);mask[3:12,4:13]=1
        scene = np.zeros((25,30),np.float32)
        scene[5:20,7:24] = t*1.3+42
        scores = masked_zncc(scene,t,mask)
        _,score,_,point = cv2.minMaxLoc(scores)
        self.assertEqual(point,(7,5));self.assertGreater(score,.999)
        t[mask==0]=255
        np.testing.assert_allclose(scores,masked_zncc(scene,t,mask),atol=2e-5)


if __name__ == '__main__':
    unittest.main()
