import importlib.util
from pathlib import Path
import unittest

import cv2
import numpy as np

from recognition.native.core_spatial_features import extract, hud_features, domain_candidates


class CoreSpatialTests(unittest.TestCase):
    def test_hud_reads_only_top_icon_region(self):
        frame = np.full((720, 1280, 3), 60, dtype=np.uint8)
        a = hud_features(frame)
        frame[200:] = 255
        np.testing.assert_array_equal(a, hud_features(frame))
        self.assertEqual(a.shape, (576,))

    def test_hud_follows_black_padding(self):
        frame = np.random.default_rng(3).integers(30, 255, (360, 640, 3), dtype=np.uint8)
        padded = cv2.copyMakeBorder(frame, 50, 70, 20, 40, cv2.BORDER_CONSTANT)
        np.testing.assert_array_equal(hud_features(frame), hud_features(padded))

    def test_luminance_retains_legacy_features(self):
        frame = np.random.default_rng(4).integers(0, 256, (160, 160, 3), dtype=np.uint8)
        centers = {'node:r1c1': (80, 80)}
        a, b = extract(frame, centers, 60), extract(frame, centers, 60, include_luminance=True)
        self.assertEqual(b['features'].shape, (1, 368))
        np.testing.assert_array_equal(a['features'], b['features'][:, :304])

    def test_features_are_finite_and_do_not_mutate_pixels(self):
        frame = np.random.default_rng(19).integers(0, 256, (200, 200, 3), dtype=np.uint8)
        before = frame.copy()
        result = extract(frame, {'node:r1c1': (100, 100)}, 60)
        self.assertEqual(result['features'].shape, (1, 304))
        self.assertTrue(np.isfinite(result['features']).all())
        np.testing.assert_array_equal(frame, before)

    def test_node_identifier_does_not_change_features(self):
        frame = np.random.default_rng(7).integers(0, 256, (160, 160, 3), dtype=np.uint8)
        a = extract(frame, {'node:r1c1': (80, 80)}, 50)
        b = extract(frame, {'node:r8c9': (80, 80)}, 50)
        np.testing.assert_array_equal(a['features'], b['features'])

    def test_partial_patches_are_not_fabricated(self):
        frame = np.zeros((100, 100, 3), dtype=np.uint8)
        value = extract(frame, {'node:r1c1': (1, 1)}, 50)
        self.assertEqual(value['ids'], [])
        self.assertEqual(value['features'].shape, (0, 304))

    def test_constant_pixels_are_finite(self):
        value = extract(np.full((100, 100, 3), 80, np.uint8), {'node:r1c1': (50, 50)}, 40)
        self.assertTrue(np.isfinite(value['features']).all())

    def test_fitted_pitch_normalizes_resolution(self):
        frame = np.random.default_rng(2).integers(0, 256, (100, 100, 3), dtype=np.uint8)
        large = cv2.resize(frame, (200, 200), interpolation=cv2.INTER_NEAREST)
        a = extract(frame, {'node:r1c1': (50, 50)}, 40)
        b = extract(large, {'node:r1c1': (100, 100)}, 80)
        self.assertEqual(a['features'].shape, b['features'].shape)
        np.testing.assert_allclose(np.asarray(a['boxes'])*2, b['boxes'])

    def test_domain_geometry_uses_relative_slots(self):
        ids = [f'node:r{r+1}c{c+1}' for r in range(7) for c in range(7)]
        shifted = [f'node:r{r+5}c{c+6}' for r in range(7) for c in range(7)]
        score = np.asarray([1. if abs(r-3)+abs(c-3) <= 2 else -1. for r in range(7) for c in range(7)])
        a, radius = domain_candidates(ids, score, 'manhattan')
        b, _ = domain_candidates(shifted, score, 'manhattan')
        np.testing.assert_array_equal(a, b)
        self.assertEqual(ids[np.argmax(a)], 'node:r4c4')
        self.assertEqual(radius[np.argmax(a)], 2)
        fit, radius = domain_candidates(ids, score, 'manhattan', objective='squared-error')
        self.assertEqual(ids[np.argmax(fit)], 'node:r4c4')
        self.assertEqual(fit.max(), 0)

    def test_capture_split_keeps_repeats_together(self):
        path = Path(__file__).resolve().parents[1]/'tools/evaluate-core-spatial-114.py'
        spec = importlib.util.spec_from_file_location('core_experiment', path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        mapping = module.split_groups(['clip-a', 'clip-b', 'clip-a', 'still-c'])
        self.assertEqual(mapping, module.split_groups(['still-c', 'clip-a', 'clip-b']))

    def test_training_head_ignores_held_out_labels(self):
        path = Path(__file__).resolve().parents[1]/'tools/evaluate-core-spatial-114.py'
        spec = importlib.util.spec_from_file_location('core_experiment_isolation', path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        captures = [{'ids': ['node:r1c1', 'node:r1c2'], 'features': np.eye(2)} for _ in range(2)]
        labels = [{'captureGroup': str(i), 'sourceSlot': [0, 0],
                   'trainingRoles': {'sourceAppearance': True}} for i in range(2)]
        a = module.fit_head(captures, labels, [0], 'source')
        labels[1]['sourceSlot'] = [99, 99]
        b = module.fit_head(captures, labels, [0], 'source')
        for key in a:
            np.testing.assert_array_equal(a[key], b[key])


if __name__ == '__main__':
    unittest.main()
