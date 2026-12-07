import json
from pathlib import Path
import unittest

import numpy as np

from recognition.native.canny_construction_recognizer import (
    construction_geometry, prepare_score_masks, score_construction, score_construction_batch)

ROOT = Path(__file__).resolve().parents[1]


class BatchScoringTests(unittest.TestCase):
    def test_all_catalog_shapes_match_reference_with_visibility_and_missing_roads(self):
        catalog = json.loads((ROOT/'config/map-constructions.json').read_text(encoding='utf8'))['constructions']
        rng = np.random.default_rng(428)
        for shape in sorted({(c['rows'],c['columns']) for c in catalog}):
            group = [c for c in catalog if (c['rows'],c['columns'])==shape]
            masks = prepare_score_masks([construction_geometry(c) for c in group])
            for visibility in (0.,.15,.6,1.):
                cells = {k:{'density':float(rng.uniform(0,.35)), 'presence':float(rng.random()),
                            'visible':rng.random()<visibility} for k in masks['cellKeys']}
                roads = {k:float(rng.random()) for k in masks['roadKeys'] if rng.random()<visibility}
                actual = score_construction_batch(masks,cells,roads)
                for construction,a in zip(group,actual):
                    b = score_construction(construction,cells,roads)
                    self.assertEqual(set(a),set(b))
                    for key in b:
                        self.assertAlmostEqual(a[key],b[key],places=12,msg=f'{construction["id"]} {key}')

    def test_empty_road_catalog_and_all_valid_cells(self):
        construction = {'id':'custom','rows':3,'columns':5,
                        'nodes':[{'row':r,'column':c} for r in range(1,4) for c in range(1,6)],'edges':[]}
        masks = prepare_score_masks([construction_geometry(construction)])
        cells = {k:{'density':.1,'presence':.3} for k in masks['cellKeys']}
        actual = score_construction_batch(masks,cells,{})[0]
        expected = score_construction(construction,cells,{})
        for key in expected:
            self.assertAlmostEqual(actual[key],expected[key],places=12)


if __name__ == '__main__':
    unittest.main()
