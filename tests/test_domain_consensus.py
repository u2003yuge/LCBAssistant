import sys
from pathlib import Path
import unittest

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from recognition.native.domain_tile_consensus import bank, analyze, candidate_geometry, rank_scores, identify, review_core
from recognition.native.domain_tile_evidence import TILE_BITS
from recognition.native.node_attributes import artwork


class DomainConsensusTests(unittest.TestCase):
    def test_consensus_requires_positive_central_evidence_and_both_boundaries(self):
        baseline = {'nodeId': None, 'status': 'ambiguous', 'score': .1, 'margin': .01,
                    'candidates': [{'nodeId': 'node:r2c2', 'score': .1}]}
        analysis = {'variants': {'signed-mean': {'top1': 'node:r2c2'}, 'orientation-mean': {'top1': 'node:r2c2'}}}
        self.assertEqual(review_core(baseline, analysis)['nodeId'], 'node:r2c2')
        self.assertIsNone(baseline['nodeId'])
        analysis['variants']['signed-mean']['top1'] = 'node:r1c1'
        self.assertIsNone(review_core(baseline, analysis)['nodeId'])
        confirmed = dict(baseline, nodeId='node:r3c3', status='confirmed')
        self.assertIs(review_core(confirmed, analysis), confirmed)
        analysis['variants']['signed-mean']['top1'] = 'node:r2c2'
        disagreement = {'variants': {'signed-mean': {'top1': 'node:r1c1'}, 'orientation-mean': {'top1': 'node:r1c1'}}}
        self.assertIsNone(review_core(baseline, analysis, disagreement)['nodeId'])
        self.assertEqual(review_core(baseline, analysis, analysis)['nodeId'], 'node:r2c2')

    def test_compact_and_full_scores_agree(self):
        image = np.random.default_rng(117).integers(0, 255, (420, 520, 3), dtype=np.uint8)
        centers = {'node:r1c1': [140, 140], 'node:r3c3': [300, 300]}
        compact, full = analyze(image, centers, 80, True), analyze(image, centers, 80)
        for key, value in compact['variants'].items():
            self.assertEqual(value, full['variants'][key])

    def test_kernel_bank_only_contains_shipped_template_directions(self):
        templates, mask = bank(40)
        self.assertEqual(set(templates), {'signed', 'orientation', 'highpass', 'magnitude'})
        for value in templates.values():
            self.assertEqual(value.shape[0], 14)
            np.testing.assert_allclose(np.linalg.norm(value, axis=1), 1., atol=1e-5)
        self.assertEqual(mask.shape, (40, 40))

    def test_margin_compares_distinct_core_nodes(self):
        ranking = [{'nodeId': 'node:r2c2', 'score': .8}, {'nodeId': 'node:r2c2', 'score': .79},
                   {'nodeId': 'node:r1c1', 'score': .3}]
        for item in ranking:
            item.update(radius=2, metric='manhattan')
        result = identify(ranking, {'node:r2c2': (10, 10), 'node:r1c1': (0, 0)})
        self.assertAlmostEqual(result['margin'], .5)
        self.assertIsNone(result['nodeId'])
        self.assertEqual(result['status'], 'ambiguous')

    def test_blank_never_has_positive_evidence(self):
        result = analyze(np.zeros((420, 520, 3), np.uint8),
                         {'node:r1c1': [140, 140], 'node:r3c3': [300, 300]}, 80)
        self.assertTrue(result['variants'])
        self.assertTrue(all(p['nodeId'] is None and p['top1'] is None for p in result['variants'].values()))

    def test_synthetic_tiles_recover_source_under_scale_and_brightness(self):
        for pitch, brightness in ((48, 1.), (80, .5)):
            image = np.full((pitch*10, pitch*10, 3), 20, np.uint8)
            centers = {f'node:r{r}c{c}': [pitch*(c+1), pitch*(r+1)] for r in range(1, 6) for c in range(1, 6)}
            for row in range(0, 6):
                for col in range(0, 6):
                    corners = np.array([[col, row], [col+1, row], [col, row+1], [col+1, row+1]])
                    bits = int(((np.abs(corners-[3, 3]).sum(axis=1) <= 2)*[1, 2, 4, 8]).sum())
                    if bits not in TILE_BITS.values():
                        continue
                    index = next(i for i, b in TILE_BITS.items() if b == bits)
                    alpha = cv2.resize(artwork(f'area_tiles_128/area_tile_{index}.png')[:, :, 3], (pitch, pitch))
                    x, y = pitch*(col+1), pitch*(row+1)
                    image[y:y+pitch, x:x+pitch] = (20+alpha[..., None]*brightness*.7).astype(np.uint8)
            result = analyze(image, centers, pitch)
            self.assertEqual(result['variants']['signed-mean']['top1'], 'node:r3c3')
            self.assertEqual(result['variants']['highpass-mean']['top1'], 'node:r3c3')

    def test_empty_centers_and_invalid_pitch(self):
        image = np.zeros((100, 100, 3), np.uint8)
        self.assertEqual(analyze(image, {}, 80)['variants'], {})
        with self.assertRaises(ValueError):
            analyze(image, {}, 0)

    def test_hope_prior_only_uses_empty_centres_manhattan_and_difficulty_radius(self):
        ids = ['node:r1c1', 'node:r2c2', 'node:r3c3']
        slots = np.array([[1, 1], [2, 2], [3, 3]])
        cells = [{'slot': [1, 1]}, {'slot': [2, 2]}]
        candidates, _ = candidate_geometry(
            ids, slots, cells, center_ids={'node:r2c2'},
            metrics=('manhattan',), radii=(3,))
        self.assertTrue(candidates)
        self.assertEqual({item['nodeId'] for item in candidates}, {'node:r2c2'})
        self.assertEqual({item['metric'] for item in candidates}, {'manhattan'})
        self.assertEqual({item['radius'] for item in candidates}, {3})


if __name__ == '__main__':
    unittest.main()
