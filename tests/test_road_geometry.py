"""The faster road coordinate construction must preserve every sampled pixel."""
import os
import unittest
from unittest.mock import patch

import numpy as np

from recognition.native.canny_construction_recognizer import (
    SEARCH_ROI, SEEDS, cell_integrals, grid_endpoints, registered_geometry, seed_cell_features,
)


class RoadGeometryTests(unittest.TestCase):
    def test_fractional_partial_and_full_grids_match_reference(self):
        rng = np.random.default_rng(113)
        for shape in SEEDS:
            rows, columns = map(int, shape.split('x'))
            for _ in range(80):
                seed = (*rng.uniform((-300, -220), (400, 250)),
                        *rng.uniform((45, 45), (240, 240)))
                kwargs = dict(sample_step=int(rng.integers(1, 9)),
                              width=int(rng.integers(1, 10)))
                with patch.dict(os.environ, {'LCB_ROAD_GEOMETRY': 'reference'}):
                    expected = registered_geometry(rows, columns, seed, SEARCH_ROI, **kwargs)
                with patch.dict(os.environ, {'LCB_ROAD_GEOMETRY': 'split'}):
                    actual = registered_geometry(rows, columns, seed, SEARCH_ROI, **kwargs)
                self.assertEqual(expected.keys(), actual.keys())
                for key in expected:
                    if isinstance(expected[key], np.ndarray):
                        np.testing.assert_array_equal(actual[key], expected[key], err_msg=key)
                    else:
                        self.assertEqual(actual[key], expected[key], key)

    def test_cached_topology_is_read_only(self):
        self.assertFalse(grid_endpoints(5, 7).flags.writeable)

    def test_batch_cell_features_equal_reference(self):
        rng = np.random.default_rng(113)
        size = (SEARCH_ROI[3], SEARCH_ROI[2])
        edges = rng.integers(0, 2, size, dtype=np.uint8)*255
        hsv = rng.integers(0, 256, (*size, 3), dtype=np.uint8)
        lab = rng.integers(0, 256, (*size, 3), dtype=np.uint8)
        integrals = cell_integrals(edges, hsv, lab)
        geometries = [registered_geometry(5, 7, seed, SEARCH_ROI) for seed in
                      [(100, 100, 90, 90), (-250.4, -200.5, 170.3, 170.3),
                       (1400, 800, 90, 90), (250.7, 30.1, 211.3, 187.5)]]
        with patch.dict(os.environ, {'LCB_SEED_CELLS': 'reference'}):
            expected = seed_cell_features(edges, hsv, lab, geometries, integrals)
        with patch.dict(os.environ, {'LCB_SEED_CELLS': 'batch'}):
            actual = seed_cell_features(edges, hsv, lab, geometries, integrals)
            self.assertEqual(seed_cell_features(edges, hsv, lab, [], integrals), [])
        self.assertEqual(actual, expected)

    def test_invalid_mode_rejected(self):
        with patch.dict(os.environ, {'LCB_ROAD_GEOMETRY': 'typo'}):
            with self.assertRaises(ValueError):
                registered_geometry(5, 7, (100, 100, 90, 90), SEARCH_ROI)


if __name__ == '__main__':
    unittest.main()
