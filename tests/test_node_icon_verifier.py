import copy
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

import numpy as np
import cv2

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from recognition.native import node_icon_verifier as icons


class IconTests(unittest.TestCase):
    def test_no_review_targets_skips_template_preparation(self):
        with patch.object(icons,'templates') as templates:
            result=icons.verify_nodes(np.zeros((32,32,3),np.uint8),[],{},101,'fuse')
        templates.assert_not_called()
        self.assertEqual(result,{'reviewed':0,'changed':0,'mode':'fuse'})

    def test_highres_experiment_respects_explicit_off(self):
        from recognition.native import paddleocr_recognizer as native
        for mode, expected in (('off',0),('auto',1)):
            with patch.dict(os.environ, {'LCB_HIGHRES_ICON_REVIEW':'1'}), patch.object(
                    native,'decode_image',return_value=np.zeros((720,1280,3),np.uint8)), patch.object(
                    native,'REC_SESSION') as session, patch.object(icons,'verify_nodes',return_value={
                        'mode':'fuse','changed':0,'reviewed':0}) as verify:
                session.get_providers.return_value=['CPUExecutionProvider']
                native.process({'imageDataUrl':'unused','nodeIconMode':mode})
            self.assertEqual(verify.call_count,expected)

    def test_catalog_completeness_and_experiment_cache_isolation(self):
        with patch.dict(os.environ,{'LCB_ICON_CATALOG':'complete'}):
            complete = icons.templates()
        with patch.dict(os.environ,{'LCB_ICON_CATALOG':'legacy'}):
            legacy = icons.templates()
        self.assertEqual(len(complete)-len(legacy),8)
        self.assertEqual({x[0] for x in complete}-{x[0] for x in legacy},{'duel','evacuate'})
        with patch.dict(os.environ,{'LCB_ICON_CATALOG':'complete'}):
            self.assertIs(icons.templates(),complete)
        with patch.dict(os.environ,{'LCB_ICON_CATALOG':'invalid'}):
            with self.assertRaises(ValueError):
                icons.templates()

    def test_alpha_refinement_matches_global_coordinates_on_fractional_grid(self):
        from recognition.native.node_attributes import artwork, match_artwork
        rng = np.random.default_rng(24)
        image = rng.integers(20,60,(400,600,3),dtype=np.uint8)
        sprite = cv2.resize(artwork('nodes/node_color/icon_hide_battle.png'),(110,110))
        alpha = sprite[:,:,3:4].astype(np.float32)/255
        image[145:255,245:355] = (sprite[:,:,:3]*alpha+image[145:255,245:355]*(1-alpha)).astype(np.uint8)
        center,pitch = (300.25,200.4),101.8
        expected = match_artwork(cv2.cvtColor(image,cv2.COLOR_BGR2GRAY),
            artwork('nodes/node_color/icon_hide_battle.png'),pitch,center,(.75,.9,1.05,1.2,1.35))
        values = [{'template':'hide_battle','score':.1,'labels':['未知的凶戾']},
                  {'template':'incident','score':.09,'labels':['不期而遇']}]
        actual = icons.refine_alpha_candidates(image,center,pitch,values)[0]
        self.assertAlmostEqual(actual['score'],expected['score'],places=5)
        self.assertEqual(actual['box'],expected['box'])
        self.assertTrue(actual['alphaRecovered'])

    def test_alpha_refinement_skips_confident_or_unrelated_candidates(self):
        for candidates in ([{'template':'hide_battle','score':.95}],
                           [{'template':'wish','score':.65}]):
            before = copy.deepcopy(candidates)
            with patch.object(icons,'match_artwork') as match:
                self.assertEqual(icons.refine_alpha_candidates(np.zeros((100,100,3),np.uint8),
                    (50,50),80,candidates),before)
            match.assert_not_called()

    def test_blur_cache_is_keyed_by_experiment_and_invalid_sigma_rejected(self):
        with patch.dict(os.environ,{'LCB_ICON_TEMPLATE_BLUR':'0'}):
            original = icons.templates()
        with patch.dict(os.environ,{'LCB_ICON_TEMPLATE_BLUR':'.7'}):
            blurred = icons.templates()
        self.assertEqual(len(original),len(blurred))
        self.assertFalse(np.array_equal(original[0][2],blurred[0][2]))
        with patch.dict(os.environ,{'LCB_ICON_TEMPLATE_BLUR':'0'}):
            self.assertIs(icons.templates(),original)
        with patch.dict(os.environ,{'LCB_ICON_TEMPLATE_BLUR':'nan'}):
            with self.assertRaises(ValueError):
                icons.templates()

    def test_skip_requires_unique_strong_nonempty_icon_without_text_conflict(self):
        icon = {'status':'confirmed','labels':['作战'],'score':.9,'margin':.2}
        self.assertTrue(icons.can_skip_ocr_fallback(icon,{'accepted':False,'prediction':'未知节点'}))
        self.assertTrue(icons.can_skip_ocr_fallback(icon,{'accepted':True,'prediction':'作战'}))
        self.assertFalse(icons.can_skip_ocr_fallback(icon,{'accepted':True,'prediction':'紧急作战'}))
        for update in ({'labels':['作战','紧急作战']},{'labels':['林间空地']},
                       {'score':.79},{'margin':.14},{'status':'ambiguous'}):
            self.assertFalse(icons.can_skip_ocr_fallback({**icon,**update},{'accepted':False}))

    def test_same_frame_icon_observation_is_reused_without_rematching(self):
        evidence = {'status':'confirmed','labels':['作战'],'score':.9,'margin':.2}
        node = {'id':'node:r1c1','text':'未知节点','confidence':0}
        with patch.object(icons,'templates',return_value=[]), patch.object(icons,'classify_icon') as classify:
            icons.verify_nodes(np.zeros((100,100,3),np.uint8),[node],{'node:r1c1':(50,50)},90,
                               'fuse',{'node:r1c1':evidence})
        classify.assert_not_called()
        self.assertEqual(node['text'],'作战')

    def test_primary_schedule_actually_omits_fallback_model_calls(self):
        from recognition.native import paddleocr_recognizer as native
        image = np.zeros((100,100,3),np.uint8)
        items = [{'id':'node:r1c1','roi':{'x':10,'y':10,'width':40,'height':20}}]
        context = {'centers':{'node:r1c1':(50,50)},'pitch':90}
        icon = {'status':'confirmed','labels':['作战'],'score':.95,'margin':.3}
        def observe(_image,probes,*_args):
            for item in probes:
                item['iconEvidence'] = icon
        with patch.object(native,'node_text_evidence',return_value={
                'hasText':True,'tightBounds':[0,0,40,20],'horizontalSpan':40}), patch.object(
                native,'recognize_crops_batch',side_effect=lambda crops,**kw:[('',0.) for _ in crops]) as ocr, patch.object(
                icons,'verify_nodes',side_effect=observe), patch.dict(os.environ,{'LCB_OCR_LEXICON_CTC':'0'}):
            results,count,_,_ = native.recognize_node_semantics_batch(
                image,items,96,['作战','紧急作战'],icon_context=context)
        self.assertEqual(ocr.call_count,1)
        self.assertEqual(count,0)
        self.assertEqual(context['skippedFallbacks'],1)
        self.assertTrue(results[0]['iconSkippedFallback'])
        self.assertEqual(context['observations']['node:r1c1'],icon)

    def test_auto_uses_source_pitch_not_padded_frame_size(self):
        transform = {'frameToSource':[[.5,0,240],[0,.5,120]]}
        self.assertEqual(icons.resolve_mode('auto',100,transform),('fuse',50))
        self.assertEqual(icons.resolve_mode('auto',100),('off',100))
        self.assertEqual(icons.resolve_mode('off',100,transform),('off',50))
        self.assertEqual(icons.resolve_mode('auto',141,None,.5),('fuse',70.5))
        self.assertEqual(icons.resolve_mode('auto',100,None,.5),('fuse',50))
        for invalid in (0,-1,float('nan'),100):
            with self.assertRaises(ValueError):
                icons.resolve_mode('auto',100,None,invalid)
        with self.assertRaises(ValueError):
            icons.resolve_mode('bad',100)

    def test_color_pruning_preserves_top_three_scores(self):
        rng = np.random.default_rng(32)
        image = rng.integers(0,256,(81,81,3),dtype=np.uint8)
        matches = []
        for i in range(100):
            histogram = icons.color_histogram(rng.integers(0,256,(20,20,3),dtype=np.uint8))
            matches.append({'labels':[str(i%13)],'template':str(i),
                            'score':float(rng.uniform(-.2,1)),
                            'localBox':(i%60,i%50,20,20),
                            'histogram':histogram if i%3 else None})
        for use_color in (False,True):
            self.assertEqual(icons.rank_matches(matches,image,use_color,True),
                             icons.rank_matches(matches,image,use_color,False))

    def test_out_of_frame_is_not_synthetic_black_evidence(self):
        image = np.zeros((200,200,3),np.uint8)
        for center,pitch in (((2,100),101),((100,100),0),((float('nan'),100),101)):
            self.assertEqual(icons.classify_icon(image,center,pitch)['status'],'unknown')

    def test_player_template_is_excluded_and_wish_stays_ambiguous(self):
        self.assertFalse(any('marker' in key or 'cursor' in key for key in icons.ICON_LABELS))
        self.assertEqual(len(icons.ICON_LABELS['wish']),3)

    def test_strong_ocr_is_preserved_and_empty_can_be_recovered(self):
        nodes = [{'id':'strong','text':'作战','confidence':.95,'semantic':{'accepted':True}},
                 {'id':'empty','text':'空节点','confidence':1.,'textEvidence':{'hasText':True}},
                 {'id':'alias','text':'未知节点','confidence':0}]
        before = copy.deepcopy(nodes[0])
        results = [{'status':'confirmed','labels':['紧急作战'],'score':.9,'margin':.2},
                   {'status':'confirmed','labels':list(icons.ICON_LABELS['wish']),'score':.9,'margin':.2}]
        with patch.object(icons,'templates',return_value=[]), patch.object(
                icons,'classify_icon',side_effect=results), patch.dict(os.environ,{'LCB_ICON_WORKERS':'1'}):
            info = icons.verify_nodes(np.zeros((200,200,3),np.uint8),nodes,
                                      {n['id']:(100,100) for n in nodes},101,'fuse')
        self.assertEqual(nodes[0],before)
        self.assertEqual(nodes[1]['text'],'紧急作战')
        self.assertEqual(nodes[1]['ocrBeforeIcon']['text'],'空节点')
        self.assertEqual(nodes[2]['text'],'未知节点')
        self.assertEqual(info['changed'],1)

    def test_observe_never_changes_semantics(self):
        node = {'id':'a','text':'未知节点','confidence':0}
        evidence = {'status':'confirmed','labels':['作战'],'score':.99,'margin':.3}
        with patch.object(icons,'templates',return_value=[]), patch.object(
                icons,'classify_icon',return_value=evidence):
            icons.verify_nodes(np.zeros((200,200,3),np.uint8),[node],{'a':(100,100)},101,'observe')
        self.assertEqual(node['text'],'未知节点')
        self.assertIn('iconEvidence',node)


if __name__ == '__main__':
    unittest.main()
