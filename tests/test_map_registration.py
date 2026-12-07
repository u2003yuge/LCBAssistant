import importlib.util
from pathlib import Path
import sys
import unittest

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native.map_registration import empty_anchors, lattice_models, map_bounds, seed_candidates
from recognition.native.canny_construction_recognizer import center, geometry_cache, SEARCH_ROI
from recognition.native.paddleocr_recognizer import label_band_edges, registered_construction, build_player_grid_candidates, clip_node_regions

spec = importlib.util.spec_from_file_location('reproduction_eval', ROOT/'tools/evaluate-blackstream-reproduction.py')
evaluation = importlib.util.module_from_spec(spec)
spec.loader.exec_module(evaluation)


class RegistrationTests(unittest.TestCase):
    def test_icon_audit_counts_recovery_and_regression_separately(self):
        annotation = {'nodes':[{'slot':[i,0],'type':{'label_zh':'作战'}} for i in range(3)]}
        result = {'results':[
            {'id':'node:r1c1','text':'作战','ocrBeforeIcon':{'text':'未知节点'},'iconSkippedFallback':True},
            {'id':'node:r1c2','text':'紧急作战','ocrBeforeIcon':{'text':'作战'}},
            {'id':'node:r1c3','text':'空节点','ocrBeforeIcon':{'text':'未知节点'}}]}
        scored = evaluation.score_nodes(annotation,result)
        self.assertEqual(scored['iconAudit'],{'recovered':1,'regressed':1,
            'changed-still-wrong':1,'compared-to-primary-only':1})
        self.assertEqual(scored['slotPredictions']['node:r1c1']['prediction'],'作战')
        self.assertEqual(scored['slotPredictions']['node:r1c2']['beforeIcon'],'作战')

    def test_error_stage_counts_partition_wrong_ground_truth_nodes(self):
        annotation = {'nodes':[{'slot':[i,0],'type':{'label_zh':'作战'}} for i in range(4)]}
        result = {'results':[
            {'id':'node:r1c1','text':'林间空地','textEvidence':{'hasText':False}},
            {'id':'node:r1c2','text':'未知节点','textEvidence':{'hasText':True}},
            {'id':'node:r1c3','text':'不期而遇','textEvidence':{'hasText':True}}]}
        scored = evaluation.score_nodes(annotation,result)
        self.assertEqual(scored['failureStages'],{'text-gate-miss':1,'ocr-rejected':1,'wrong-class':1,'missing-slot':1})
        self.assertEqual(sum(scored['failureStages'].values()),scored['expected']-scored['hits'])

    def test_pixel_lattice_recovers_zoom_translation_and_right_edge(self):
        image = np.zeros((720, 1280, 3), np.uint8)
        icon = cv2.imread(str(ROOT/'assets/recognition/maa/blackflow/empty.png'))
        icon = cv2.resize(icon, (25, 25))
        for row, column in ((0, 1), (0, 2), (1, 0), (1, 3), (2, 4), (2, 1)):
            cx, cy = 440+column*173, 185+row*173
            if cx+13 <= 1280:
                image[cy-12:cy+13, cx-12:cx+13] = icon
        anchors = empty_anchors(image)
        self.assertTrue(any(a['center'][0] > 1101 for a in anchors))
        models = lattice_models(anchors)
        self.assertTrue(any(abs(m['step']-173) < 1 for m in models))
        seeds = seed_candidates(models, 3, 5, (438, 242, 101, 101), anchors)
        self.assertTrue(any(abs(s[0]-440) < 1 and abs(s[1]-185) < 1 for s in seeds))

    def test_registered_roi_and_cache_probes_share_coordinates(self):
        seed = (187., 144., 101., 101.)
        geo = geometry_cache(4, seeds={'5x10': seed}, roi=SEARCH_ROI)
        point = center(seed, 1, 10, SEARCH_ROI)
        bounds = geo['cells'][(5, 10, 1, 10)]
        self.assertLess(bounds[0], point[0])
        self.assertGreater(bounds[2], point[0])
        roi = map_bounds(seed, 5, 10, (720, 1280, 3))
        self.assertGreater(roi[0]+roi[2], 1120)
        self.assertEqual(tuple(center(seed, 1, 10, SEARCH_ROI)+SEARCH_ROI[:2]), (1096., 144.))

    def test_upper_map_row_remains_a_valid_registered_candidate(self):
        anchors = [{'center': [x, y], 'score': .9} for x, y in
                   [(290, 75), (590, 75), (990, 175), (390, 475)]]
        seeds = seed_candidates([{'origin': [590, 75], 'step': 100}], 5, 8,
                                (287, 145, 101, 100), anchors)
        self.assertTrue(any(abs(s[1]-75) < 1 for s in seeds))
        self.assertLess(SEARCH_ROI[1], 75)

    def test_player_uses_registered_geometry_without_mutating_catalog(self):
        catalog = {'id': 'x', 'rows': 3, 'columns': 5,
                   'nodes': [{'id': 'n', 'row': 2, 'column': 3}]}
        fitted = registered_construction(catalog, {'candidates': [{'id': 'x', 'gridSeed': [200, 180, 170, 170]}]})
        roi = build_player_grid_candidates(fitted)[0]['roi']
        self.assertEqual(roi['x']+roi['width']/2, 540)
        self.assertEqual(roi['y']+roi['height']/2, 350)
        self.assertNotIn('gridSeed', catalog)

    def test_horizontal_band_excludes_vertical_road_tail(self):
        edges = np.zeros((60, 100), np.uint8)
        edges[9:20, 25:65:3] = 255
        edges[20:60, 48:50] = 255
        result = label_band_edges(edges)
        self.assertGreater(np.count_nonzero(result[9:20]), 0)
        self.assertEqual(np.count_nonzero(result[30:]), 0)

    def test_scorer_counts_wrong_classes_and_empty_alias(self):
        annotation = {'nodes': [{'slot': [0, 0], 'type': {'label_zh': '林间空地'}},
                                {'slot': [1, 0], 'type': {'label_zh': '作战'}}]}
        result = {'results': [{'id': 'node:r1c1', 'text': '空节点'},
                              {'id': 'node:r1c2', 'text': '紧急作战'},
                              {'id': 'node:r2c1', 'text': '空节点'}]}
        score = evaluation.score_nodes(annotation, result)
        self.assertEqual((score['tp'], score['fp'], score['fn']), (1, 2, 1))
        self.assertFalse(score['exact'])

    def test_clipped_roi_reports_actual_origin_for_canny_overlay(self):
        original = {'id': 'node:r1c1', 'nodeSemantic': True,
                    'roi': {'x': -12, 'y': 700, 'width': 92, 'height': 36}}
        roi = clip_node_regions([original], (720, 1280, 3))[0]['roi']
        self.assertEqual(roi, {'x': 0, 'y': 700, 'width': 80, 'height': 20})
        self.assertEqual(original['roi']['x'], -12)


if __name__ == '__main__':
    unittest.main()
