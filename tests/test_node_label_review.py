import copy
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from recognition.native import node_label_review as labels


class LabelReviewTests(unittest.TestCase):
    def setUp(self):
        self.image = np.zeros((240, 320, 3), np.uint8)
        self.item = {'id':'node:r1c1','text':'空节点','confidence':.2,
                     'textEvidence':{'hasText':True},
                     'iconEvidence':{'candidates':[{'labels':['险路尽头']}]}}
        self.lexicon = ['林间空地','险路尽头','紧急作战']

    def review(self, items, decode, **kwargs):
        return labels.review_labels(self.image, self.image, None, items,
                                    {'node:r1c1':(120,80)}, 60,
                                    self.lexicon, decode, **kwargs)

    def test_no_targets_skips_ocr(self):
        with patch.object(labels,'glyph_row_crop') as crop:
            result = self.review([],lambda *a,**k:self.fail('OCR called'))
        crop.assert_not_called()
        self.assertEqual(result['crops'],0)

    def test_explicit_off_does_not_call_review(self):
        from recognition.native import paddleocr_recognizer as native
        with patch.dict(os.environ, {'LCB_SOURCE_LABEL_REVIEW':'0'}), patch.object(
                native,'decode_image',return_value=np.zeros((720,1280,3),np.uint8)), patch.object(
                native,'REC_SESSION') as session, patch.object(labels,'review_labels') as review:
            session.get_providers.return_value=['CPUExecutionProvider']
            result = native.process({'imageDataUrl':'unused','nodeIconMode':'off'})
        review.assert_not_called()
        self.assertNotIn('labelReviewMs',result['timings'])

    def test_pipeline_defaults_to_compact(self):
        from recognition.native import paddleocr_recognizer as native
        with patch.dict(os.environ, dict(os.environ),clear=True):
            os.environ.pop('LCB_SOURCE_LABEL_REVIEW',None)
            with patch.object(native,'decode_image',return_value=np.zeros((720,1280,3),np.uint8)), patch.object(
                    native,'REC_SESSION') as session, patch.object(labels,'review_labels',return_value={
                        'elapsedMs':0,'mode':'compact'}) as review:
                session.get_providers.return_value=['CPUExecutionProvider']
                result = native.process({'imageDataUrl':'unused','nodeIconMode':'off'})
        self.assertEqual(review.call_args.kwargs['mode'],'compact')
        self.assertEqual(result['iconReview']['labelReview']['mode'],'compact')

    def test_confident_or_no_text_items_unchanged(self):
        for change in ({'text':'紧急作战'}, {'textEvidence':{'hasText':False}}):
            item = {**copy.deepcopy(self.item), **change}
            before = copy.deepcopy(item)
            self.review([item],lambda *a,**k:self.fail('OCR called'))
            self.assertEqual(item,before)

    def test_gated_skips_only_unambiguous_confirmed_empty(self):
        for status,names,skip in [('confirmed',['林间空地'],True),
                                  ('ambiguous',['林间空地'],False),
                                  ('confirmed',['林间空地','险路尽头'],False),
                                  ('confirmed',['险路尽头'],False)]:
            item = copy.deepcopy(self.item)
            item['iconEvidence'].update(status=status,labels=names)
            calls = []
            def decode(crops,**kwargs):
                calls.append(len(crops))
                return [('',0)]*len(crops)
            result = self.review([item],decode,mode='gated')
            self.assertEqual(result['skippedConfirmedEmpty'],int(skip))
            self.assertEqual(bool(calls),not skip)

    def test_broad_preserves_legacy_empty_review(self):
        item = copy.deepcopy(self.item)
        item['iconEvidence'].update(status='confirmed',labels=['林间空地'])
        result = self.review([item],lambda crops,**k:[('',0)]*len(crops))
        self.assertEqual(result['reviewed'],1)
        self.assertEqual(result['skippedConfirmedEmpty'],0)

    def test_compact_rejects_blank_without_ocr(self):
        result = self.review([copy.deepcopy(self.item)],lambda *a,**k:self.fail('OCR called'),mode='compact')
        self.assertEqual(result['crops'],0)

    def test_compact_uses_tight_then_its_own_band(self):
        item = copy.deepcopy(self.item)
        calls = []
        def decode(crops,max_width):
            calls.append((len(crops),max_width))
            return [('险路尽头',.98)]*len(crops)
        def localize(crop):
            return crop[2:9,3:20],[3,2,20,9]
        with patch.object(labels,'glyph_row_crop',side_effect=localize):
            result = self.review([item],decode,mode='compact')
        self.assertEqual(calls,[(3,96),(3,192)])
        self.assertEqual(result['changed'],1)
        self.assertEqual(item['text'],'险路尽头')

    def test_compact_does_not_widen_unsupported_text(self):
        item = copy.deepcopy(self.item)
        calls = []
        def decode(crops,max_width):
            calls.append(max_width)
            return [('紧急作战',.98)]*len(crops)
        with patch.object(labels,'glyph_row_crop',side_effect=lambda crop:(crop[2:9,3:20],[3,2,20,9])):
            result = self.review([item],decode,mode='compact')
        self.assertEqual(calls,[96])
        self.assertEqual(result['changed'],0)

    def test_compact_preserves_quoted_lexicon_names(self):
        item = copy.deepcopy(self.item)
        item['iconEvidence']['candidates'] = [{'labels':['“居民”据点']}]
        calls = []
        def decode(crops,max_width):
            calls.append(max_width)
            return [('居民据点',.99)]*len(crops)
        with patch.object(labels,'glyph_row_crop',side_effect=lambda crop:(crop[2:9,3:20],[3,2,20,9])):
            result = labels.review_labels(self.image,self.image,None,[item],{'node:r1c1':(120,80)},
                                          60,['“居民”据点'],decode,mode='compact')
        self.assertEqual(calls,[96,192])
        self.assertEqual(result['changed'],1)
        self.assertEqual(item['text'],'“居民”据点')

    def test_invalid_mode_is_rejected(self):
        with self.assertRaises(ValueError):
            self.review([],lambda *a,**k:[],mode='unlisted')

    def test_exact_label_and_icon_agreement(self):
        item = copy.deepcopy(self.item)
        result = self.review([item],lambda crops,**k:[('险路尽头',.97)]*len(crops))
        self.assertEqual(result['changed'],1)
        self.assertEqual(item['text'],'险路尽头')
        self.assertEqual(item['beforeLabelReview']['text'],'空节点')

    def test_icon_disagreement_rejects(self):
        item = copy.deepcopy(self.item)
        self.review([item],lambda crops,**k:[('紧急作战',.98)]*len(crops))
        self.assertEqual(item['text'],'空节点')
        self.assertFalse(item['labelBandReview']['accepted'])

    def test_conflicting_exact_labels_reject(self):
        item = copy.deepcopy(self.item)
        self.review([item],lambda crops,**k:[('险路尽头',.98)]*(len(crops)-1)+[('紧急作战',.98)])
        self.assertEqual(item['text'],'空节点')

    def test_low_confidence_and_single_view_reject(self):
        for predictions in ([('险路尽头',.4)]*3,[('险路尽头',.98),('',0),('',0)]):
            item = copy.deepcopy(self.item)
            self.review([item],lambda crops,**k:predictions)
            self.assertEqual(item['text'],'空节点')

    def test_crops_are_from_original_not_normalized(self):
        original = np.full((600,800,3),123,np.uint8)
        item = copy.deepcopy(self.item)
        def decode(crops, max_width):
            self.assertEqual(max_width,192)
            self.assertTrue(all(np.all(x==123) for x in crops))
            return [('',0)]*len(crops)
        labels.review_labels(self.image, original, {'frameToSource':[[2,0,10],[0,2,20]]},
                             [item],{'node:r1c1':(120,80)},60,self.lexicon,decode)
        self.assertEqual(item['labelBandReview']['observations'][0]['sourceBounds'],[192,210,308,236])

    def test_blank_and_coloured_blobs_not_text_row(self):
        self.assertIsNone(labels.glyph_row_crop(None))
        self.assertIsNone(labels.glyph_row_crop(self.image))
        for x in (25,45,65,85):
            cv2.rectangle(self.image,(x,25),(x+12,40),(30,220,30),-1)
        self.assertIsNone(labels.glyph_row_crop(self.image))

    def test_row_geometry_scales_without_filename(self):
        image = np.zeros((50,180,3),np.uint8)
        for x in (45,65,85,105):
            cv2.rectangle(image,(x,20),(x+12,35),(230,230,230),-1)
        cv2.line(image,(5,0),(25,49),(240,240,240),2)
        for scale in (1,2):
            scaled = cv2.resize(image,None,fx=scale,fy=scale,interpolation=cv2.INTER_NEAREST)
            tight,bounds = labels.glyph_row_crop(scaled)
            self.assertLessEqual(bounds[0],45*scale)
            self.assertGreater(bounds[0],25*scale)
            self.assertGreaterEqual(bounds[2],118*scale)
            self.assertGreater(tight.shape[1],tight.shape[0])


if __name__ == '__main__':
    unittest.main()
