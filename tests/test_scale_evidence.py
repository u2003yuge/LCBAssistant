import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from recognition.native.core_scale_evidence import rank_core
from recognition.native.node_attributes import artwork, recognize_core
from recognition.native.canny_construction_recognizer import registered_geometry, seed_cell_features, cell_integrals
from recognition.native.domain_tile_evidence import kernels, TILE_BITS, extract_tiles


class ScaleEvidenceTests(unittest.TestCase):
    def test_scale_review_never_replaces_confirmed_reference(self):
        result = {'nodeId': 'node:r1c1', 'status': 'confirmed'}
        with patch.dict(os.environ, {'LCB_CORE_MATCHER': 'reference', 'LCB_CORE_SCALE_REVIEW': 'canonical80'}), patch(
                'recognition.native.node_attributes.recognize_core_reference', return_value=result), patch(
                'recognition.native.core_scale_evidence.rank_core') as review:
            self.assertEqual(recognize_core(np.zeros((20, 20, 3), np.uint8), {}, 10), result)
            review.assert_not_called()

    def test_production_atlas_switch_keeps_reference_decision(self):
        image = np.random.default_rng(70).integers(0, 255, (320, 500, 3), dtype=np.uint8)
        centers = {'node:r1c1': [150, 150], 'node:r1c2': [350, 150]}
        with patch.dict(os.environ, {'LCB_CORE_MATCHER': 'reference', 'LCB_CORE_RING_REVIEW': 'off'}):
            reference = recognize_core(image, centers, 100)
        with patch.dict(os.environ, {'LCB_CORE_MATCHER': 'atlas', 'LCB_CORE_RING_REVIEW': 'off'}):
            atlas = recognize_core(image, centers, 100)
        self.assertEqual(reference['nodeId'], atlas['nodeId'])
        self.assertEqual(reference['status'], atlas['status'])
        for a, b in zip(reference['candidates'], atlas['candidates']):
            self.assertEqual(a['nodeId'], b['nodeId'])
            self.assertAlmostEqual(a['score'], b['score'], places=5)
            np.testing.assert_allclose(a['box'], b['box'])

    def test_batched_cells_preserve_each_candidates_scale(self):
        image = np.random.default_rng(116).integers(0, 255, (720, 1280, 3), dtype=np.uint8)
        edges = cv2.Canny(image, 40, 110)
        hsv, lab = cv2.cvtColor(image, cv2.COLOR_BGR2HSV), cv2.cvtColor(image, cv2.COLOR_BGR2LAB)
        with patch.dict(os.environ, {'LCB_GRID_METRICS': 'relative'}):
            geometries = [registered_geometry(3, 3, (240, 180, pitch, pitch), (0, 0, 1280, 720))
                          for pitch in (50.5, 101., 202.)]
        integrals = cell_integrals(edges, hsv, lab)
        with patch.dict(os.environ, {'LCB_SEED_CELLS': 'reference'}):
            expected = seed_cell_features(edges, hsv, lab, geometries, integrals)
        with patch.dict(os.environ, {'LCB_SEED_CELLS': 'batch'}):
            observed = seed_cell_features(edges, hsv, lab, geometries, integrals)
        self.assertEqual(observed, expected)

    def test_tile_kernels_use_alpha_and_have_distinct_directions(self):
        features, mask = kernels(40)
        self.assertEqual(features.shape, (14, 3200))
        np.testing.assert_allclose(np.linalg.norm(features, axis=1), 1, atol=1e-5)
        self.assertLess(float(features[0]@features[1]), .8)
        self.assertEqual(set(TILE_BITS.values()), set(range(1, 15)))

    def test_blank_tile_evidence_never_confirms(self):
        image = np.zeros((240, 320, 3), np.uint8)
        result = extract_tiles(image, {'node:r1c1': [80, 80], 'node:r2c2': [160, 160]}, 80)
        self.assertEqual(result['status'], 'ambiguous')
        self.assertTrue(all(c['score'] <= 0 for c in result['candidates']))

    def test_relative_probes_scale_with_observed_pitch(self):
        for pitch in (50.5, 101., 202.):
            with patch.dict(os.environ, {'LCB_GRID_METRICS': 'relative'}):
                geo = registered_geometry(3, 3, (240, 180, pitch, pitch), (0, 0, 1280, 720))
            size = geo['cellBounds'][0, 2]-geo['cellBounds'][0, 0]
            self.assertLessEqual(abs((size-1)/pitch-36/101), .03)
            self.assertEqual(geo['roadY'].shape[1], 14)

    def test_core_boxes_remain_in_input_coordinates_after_scaling(self):
        rgba = artwork('area_tiles_128/weather_eye_main.png')
        for pitch in (60, 100, 160):
            scene = np.full((720, 1280, 3), 35, np.uint8)
            size = round(pitch*1.3)
            alpha = cv2.resize(rgba[:, :, 3], (size, size)).astype(float)/255
            start = np.array([450-size//2, 330-size//2])
            scene[start[1]:start[1]+size, start[0]:start[0]+size] = (35+alpha[..., None]*180).astype(np.uint8)
            result = rank_core(scene, {'node:r1c1': [450, 330], 'node:r1c2': [750, 330]}, pitch, workers=1)
            self.assertEqual(result['nodeId'], 'node:r1c1')
            x, y, w, h = result['candidates'][0]['box']
            self.assertLess(abs(x+w/2-450), pitch*.12)
            self.assertLess(abs(y+h/2-330), pitch*.12)
            self.assertGreater(w, pitch)

    def test_blank_and_invalid_scale(self):
        scene = np.zeros((240, 320, 3), np.uint8)
        self.assertIsNone(rank_core(scene, {}, 80))
        result = rank_core(scene, {'node:r1c1': [160, 120]}, 80, workers=1)
        self.assertIsNone(result['nodeId'])
        with self.assertRaises(ValueError):
            rank_core(scene, {}, 0)

    def test_parallel_is_deterministic(self):
        scene = np.random.default_rng(116).integers(0, 255, (240, 320, 3), dtype=np.uint8)
        centers = {'node:r1c1': [110, 120], 'node:r1c2': [220, 120]}
        self.assertEqual(rank_core(scene, centers, 80, workers=1), rank_core(scene, centers, 80, workers=4))

    def test_atlas_and_local_maps_are_numerically_equivalent(self):
        scene = np.random.default_rng(19).integers(0, 255, (360, 500, 3), dtype=np.uint8)
        centers = {'node:r1c1': [150, 170], 'node:r1c2': [320, 170]}
        local = rank_core(scene, centers, 100, 0, workers=1)
        atlas = rank_core(scene, centers, 100, 0, workers=1, atlas=True)
        self.assertEqual(local['nodeId'], atlas['nodeId'])
        for a, b in zip(local['candidates'], atlas['candidates']):
            self.assertEqual(a['nodeId'], b['nodeId'])
            self.assertAlmostEqual(a['score'], b['score'], places=5)
            np.testing.assert_allclose(a['box'], b['box'])


if __name__ == '__main__':
    unittest.main()
