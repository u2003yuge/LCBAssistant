import unittest
import cv2
import numpy as np
from recognition.native.node_region_evidence import detect_node_regions
from recognition.native.domain_boundary_evidence import extract_boundary


class RegionEvidenceTests(unittest.TestCase):
    def test_blank_has_no_observed_node(self):
        value = detect_node_regions(np.zeros((200, 200, 3), np.uint8), {'n': (100, 100)}, 70)['n']
        self.assertIsNone(value['observedBox'])
        self.assertEqual(value['status'], 'grid-candidate')

    def test_circle_returns_pixel_contour(self):
        image = np.zeros((200, 200, 3), np.uint8)
        cv2.circle(image, (100, 95), 12, (255, 255, 255), 2)
        value = detect_node_regions(image, {'n': (100, 100)}, 70)['n']
        self.assertEqual(value['status'], 'contour-observed')
        x, y, w, h = value['observedBox']
        self.assertLess(x, 100)
        self.assertGreater(x+w, 100)

    def test_blank_boundary_never_invents_edges(self):
        centers = {f'n{i}': (50+i*30, 100) for i in range(4)}
        value = extract_boundary(np.zeros((200, 200, 3), np.uint8), centers, 30)
        self.assertEqual(np.count_nonzero(value['edges']), 0)
        self.assertTrue(all(s == 0 for s in value['scores'].values()))
        self.assertIsNone(value['bestCandidate'])
        self.assertEqual(value['affectedNodeIds'], [])

    def test_boxes_remain_inside_image(self):
        value = detect_node_regions(np.zeros((50, 50, 3), np.uint8), {'n': (0, 0)}, 70)['n']
        x, y, w, h = value['searchBox']
        self.assertGreaterEqual(min(x, y, w, h), 0)
        self.assertLessEqual(x+w, 50)
        self.assertLessEqual(y+h, 50)

    def test_offscreen_candidates_have_nonnegative_boxes(self):
        centers = {'left': (-500, -500), 'right': (500, 500)}
        result = detect_node_regions(np.zeros((50, 50, 3), np.uint8), centers, 70)
        for value in result.values():
            self.assertEqual(value['status'], 'grid-candidate')
            self.assertTrue(all(v >= 0 for v in value['searchBox']))

    def test_boundary_slot_ids_are_parsed_without_dropping_digits(self):
        image = np.zeros((300, 300, 3), np.uint8)
        cv2.rectangle(image, (50, 50), (210, 210), (255, 255, 255), 3)
        centers = {f'node:r{r}c{c}': (70+(c-1)*40, 70+(r-1)*40)
                   for r in range(1, 5) for c in range(1, 5)}
        value = extract_boundary(image, centers, 40)
        self.assertIsNotNone(value['bestCandidate'])
        self.assertIn(value['bestCandidate']['nodeId'], value['affectedNodeIds'])
