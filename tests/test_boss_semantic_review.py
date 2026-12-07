"""BOSS semantics cannot be accepted without non-BOSS pixel competition."""
import unittest
import os
from unittest.mock import patch

import numpy as np

from recognition.native import boss_semantic_review as review


def evidence(status='ambiguous'):
    return {'status':status, 'algorithm':'MAA', 'score':.68,
            'candidates':[{'template':'battle_boss_cadejo','labels':['险路恶敌']},
                          {'template':'empty','labels':['林间空地']},
                          {'template':'battle_elite','labels':['紧急作战']}]}


class BossReviewTests(unittest.TestCase):
    def setUp(self):
        self.image = np.zeros((300, 300, 3), np.uint8)
        self.mode = patch.dict(os.environ, {'LCB_BOSS_REVIEW_SCALE':'native'})
        self.mode.start()
        self.addCleanup(self.mode.stop)

    def test_capped_scale_maps_box_back_to_input(self):
        with patch.dict(os.environ, {'LCB_BOSS_REVIEW_SCALE':'80'}), patch.object(
                review,'match_artwork',side_effect=lambda gray,path,pitch,center,factors:
                {'score':.9 if 'shchmr' in path else .2,'box':[30,30,40,40]}) as matcher:
            result = review.review_boss_semantics(self.image,(150,150),160,evidence())
        self.assertEqual(matcher.call_args.args[2],80)
        self.assertEqual(result['fullSpriteReview']['scale'],.5)
        self.assertEqual(result['candidates'][0]['box'],[60,60,80,80])

    def run_review(self, scores, item=None):
        def match(gray, path, pitch, center, factors):
            self.assertEqual(gray.shape, (200, 200))
            self.assertEqual(center, (100, 100))
            return {'score':scores.get(path.split('/')[-1],.2), 'box':[80,80,40,40]}
        with patch.object(review, 'match_artwork', side_effect=match) as matcher:
            result = review.review_boss_semantics(self.image,(150,150),100,item or evidence())
        return result, matcher

    def test_correct_boss_can_recover_semantics_with_competitors(self):
        original = evidence()
        result, matcher = self.run_review({'icon_battle_boss_shchmr$0.png':.86,
                                           'icon_empty$0.png':.5},original)
        self.assertEqual(matcher.call_count, 8)
        self.assertEqual(original['status'], 'ambiguous')
        self.assertEqual(result['status'], 'confirmed')
        self.assertEqual(result['candidates'][0]['template'], 'shchmr')
        self.assertEqual(result['candidates'][0]['box'], [130,130,40,40])

    def test_stronger_nonboss_prevents_boss_acceptance(self):
        result, _ = self.run_review({'icon_battle_boss_shchmr$0.png':.86,
                                     'icon_empty$0.png':.91})
        self.assertEqual(result['status'], 'ambiguous')

    def test_small_margin_or_low_score_stays_ambiguous(self):
        for boss, other in ((.86,.81),(.69,.3)):
            result,_ = self.run_review({'icon_battle_boss_shchmr$0.png':boss,
                                        'icon_empty$0.png':other})
            self.assertEqual(result['status'], 'ambiguous')

    def test_boss_identity_ambiguity_is_not_semantic_ambiguity(self):
        result,_ = self.run_review({'icon_battle_boss_shchmr$0.png':.86,
                                    'icon_battle_boss_cadejo$0.png':.85})
        self.assertEqual(result['status'], 'confirmed')
        self.assertNotIn('bossId',result)

    def test_confirmed_or_missing_nonboss_competitor_skips(self):
        for item in (evidence('confirmed'), {'candidates':[{'labels':['险路恶敌']}]},
                     {'candidates':[{'labels':['林间空地'],'template':'empty'}]}):
            result,matcher = self.run_review({},item)
            self.assertIs(result,item)
            matcher.assert_not_called()

    def test_failed_templates_do_not_accept(self):
        with patch.object(review,'match_artwork',return_value={'score':-1.}):
            result = review.review_boss_semantics(self.image,(150,150),100,evidence())
        self.assertEqual(result['status'],'ambiguous')

    def test_missing_rival_artwork_cannot_invent_margin(self):
        def match(gray,path,pitch,center,factors):
            return ({'score':.9,'box':[10,10,20,20]} if 'boss' in path else {'score':-1.})
        with patch.object(review,'match_artwork',side_effect=match):
            result = review.review_boss_semantics(self.image,(150,150),100,evidence())
        self.assertEqual(result['status'],'ambiguous')


if __name__ == '__main__':
    unittest.main()
