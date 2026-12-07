import unittest
from unittest.mock import patch

from recognition.native import ocr_suffix_review as review
from recognition.native.node_icon_verifier import prepared_templates


def node(first='作战',second='紧急作战',selected='作战'):
    return {'id':'node:r1c2','text':selected,'confidence':.98,'detected':True,
            'primary':{'prediction':first,'raw':first,'confidence':.98,'accepted':True,'exact':True},
            'fallback':{'prediction':second,'raw':second,'confidence':.96,'accepted':True,'exact':True}}


def icon(label='紧急作战',score=.85,margin=.20):
    return {'labels':[label],'status':'confirmed','score':score,'margin':margin}


class SuffixReviewTests(unittest.TestCase):
    def test_diagnostic_scales_do_not_mutate_default_catalog(self):
        regular = prepared_templates()
        shapes = [(item[0],item[2].shape) for item in regular]
        fine = prepared_templates(scales=tuple(i/40 for i in range(32,51)))
        self.assertEqual(len(fine)*4,len(regular)*19)
        self.assertIs(prepared_templates(),regular)
        self.assertEqual([(item[0],item[2].shape) for item in regular],shapes)

    def test_icon_supports_complete_name_without_new_ocr(self):
        item = node()
        self.assertTrue(review.resolve_conflict(item,review.conflicting_views(item),icon()))
        self.assertEqual(item['text'],'紧急作战')
        self.assertEqual(item['confidence'],.96)
        self.assertEqual(item['beforeSuffixReview']['text'],'作战')
        self.assertEqual(item['primary']['prediction'],'作战')

    def test_shorter_label_can_win(self):
        item = node('紧急作战','作战','紧急作战')
        review.resolve_conflict(item,review.conflicting_views(item),icon('作战'))
        self.assertEqual(item['text'],'作战')

    def test_no_change_if_current_label_is_supported(self):
        item = node(selected='紧急作战')
        self.assertFalse(review.resolve_conflict(item,review.conflicting_views(item),icon()))
        self.assertNotIn('beforeSuffixReview',item)

    def test_uncertain_or_third_class_remains_unresolved(self):
        for evidence in (icon(score=.79),icon(margin=.14),icon('不期而遇'),
                         dict(icon(),status='ambiguous'),dict(icon(),labels=['作战','紧急作战'])):
            item = node()
            review.resolve_conflict(item,review.conflicting_views(item),evidence)
            self.assertEqual(item['text'],'未知节点')
            self.assertFalse(item['semantic']['accepted'])

    def test_unrelated_agreeing_and_weak_views_are_not_targets(self):
        for item in (node('作战','不期而遇'),node('作战','作战'),node(selected='未知节点')):
            self.assertIsNone(review.conflicting_views(item))
        for key,value in [('exact',False),('accepted',False),('confidence',.79)]:
            item = node()
            item['fallback'][key]=value
            self.assertIsNone(review.conflicting_views(item))

    def test_same_frame_evidence_is_reused_without_reclassification(self):
        item = node()
        item['iconEvidence']=icon()
        with patch.object(review,'classify_icon') as classify:
            result=review.review_suffix_conflicts(None,[item],{item['id']:(100,100)},90)
        classify.assert_not_called()
        self.assertEqual(result,{'reviewed':1,'changed':1})

    def test_missing_center_skips(self):
        with patch.object(review,'classify_icon') as classify:
            self.assertEqual(review.review_suffix_conflicts(None,[node()],{},90),
                             {'reviewed':0,'changed':0})
        classify.assert_not_called()


if __name__=='__main__':
    unittest.main()
