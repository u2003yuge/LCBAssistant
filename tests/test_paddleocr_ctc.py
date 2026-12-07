import unittest
import base64
import json
import sys
from pathlib import Path
from unittest.mock import patch

import numpy as np
import cv2

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from recognition.native.paddleocr_recognizer import (
    ctc_greedy_decode,
    ctc_lexicon_decode,
    preprocess_rec_batch,
    normalize_input_frame,
    node_text_evidence,
    resolve_node_text,
    should_fallback_node,
    needs_wide_context,
    should_review_wide_context,
    static_frame_analysis,
    static_frame_matches,
    static_frame_signature,
    fast_frame_probe,
    decode_request_frame,
    retain_decoded_probe_frame,
    LazyOrtSession,
    DECODED_FRAME_CACHE,
    STATIC_RECOGNITION_CACHE,
    enhanced_text_crop,
    tight_text_crop,
    detect_realtopia_core,
)
from recognition.native.canny_construction_recognizer import (
    MAP_ROI,
    SEEDS,
    all_cell_features,
    all_road_features,
    center,
    geometry_cache,
    line_score,
    line_score_from_probes,
    local_features_from_bounds,
    score_construction,
)
from recognition.native.opencv_orb_matcher import (
    select_player_best,
    scan_player_candidates,
    _focus_ring_scores,
    match_candidate,
)
from recognition.native import opencv_orb_matcher
from recognition.native import paddleocr_recognizer as native_recognizer


def logits(indices, classes=5):
    output = np.full((len(indices), classes), -10.0, dtype=np.float32)
    for timestep, index in enumerate(indices):
        output[timestep, index] = 10.0
    return output


class PaddleOcrCtcDecodeTest(unittest.TestCase):
    def test_onnx_sessions_are_lazy_and_can_be_released(self):
        class FakeInput:
            name = "renamed-input"

        class FakeSession:
            def __init__(self):
                self.feed = None

            def get_inputs(self):
                return [FakeInput()]

            def run(self, _outputs, feeds):
                self.feed = feeds
                return ["ok"]

            def get_providers(self):
                return ["CPUExecutionProvider"]

        fake = FakeSession()
        session = LazyOrtSession(native_recognizer.REC_MODEL,
                                 factory=lambda _model: fake)
        self.assertFalse(session.loaded)
        self.assertEqual(session.run(None, {"x": 1}), ["ok"])
        self.assertTrue(session.loaded)
        self.assertEqual(fake.feed, {"renamed-input": 1})
        self.assertEqual(session.get_providers(), ["CPUExecutionProvider"])
        session.release()
        self.assertFalse(session.loaded)

    def test_skipped_fast_probe_does_not_retain_full_decoded_frame(self):
        image = np.full((720, 1280, 3), 37, dtype=np.uint8)
        encoded = base64.b64encode(cv2.imencode(".jpg", image)[1]).decode("ascii")
        key = "unit-deferred-frame-cache"
        request = {"imageDataUrl": f"data:image/jpeg;base64,{encoded}",
                   "frameCacheKey": key, "fastFrameProbe": True,
                   "deferDecodedFrameCache": True}
        DECODED_FRAME_CACHE.pop(key, None)
        try:
            decoded, cache_hit = decode_request_frame(request)
            self.assertFalse(cache_hit)
            self.assertNotIn(key, DECODED_FRAME_CACHE)
            retain_decoded_probe_frame(key, decoded)
            reused, cache_hit = decode_request_frame({
                "frameCacheKey": key, "reuseDecodedFrame": True
            })
            self.assertTrue(cache_hit)
            self.assertIs(reused, decoded)
            self.assertNotIn(key, DECODED_FRAME_CACHE)
        finally:
            DECODED_FRAME_CACHE.pop(key, None)

    def test_fast_frame_probe_skips_an_unchanged_authoritative_map(self):
        image = np.zeros((720, 1280, 3), dtype=np.uint8)
        construction = {"rows": 1, "columns": 1,
                        "nodes": [{"row": 1, "column": 1}],
                        "gridSeed": [300, 300, 101, 101],
                        "mapRoi": [79, 95, 1022, 504]}
        signature = static_frame_signature(image, construction)
        STATIC_RECOGNITION_CACHE["unit-fast-probe"] = {
            "signature": signature, "autoConstructionId": "unit",
            "constructionRanking": {"candidates": [{"id": "unit",
                "gridSeed": construction["gridSeed"], "mapRoi": construction["mapRoi"]}]},
            "playerScan": None
        }
        try:
            result = fast_frame_probe(image, "unit-fast-probe")
            self.assertEqual(result["recommendedAction"], "skip")
            self.assertFalse(result["shouldRecognize"])
        finally:
            STATIC_RECOGNITION_CACHE.pop("unit-fast-probe", None)

    def test_fast_frame_probe_requests_incremental_work_for_action_change(self):
        image = np.zeros((720, 1280, 3), dtype=np.uint8)
        construction = {"rows": 1, "columns": 1,
                        "nodes": [{"row": 1, "column": 1}],
                        "gridSeed": [300, 300, 101, 101]}
        signature = static_frame_signature(image, construction)
        STATIC_RECOGNITION_CACHE["unit-fast-action"] = {
            "signature": signature, "autoConstructionId": "unit",
            "constructionRanking": {"candidates": [{"id": "unit",
                "gridSeed": construction["gridSeed"]}]}, "playerScan": None
        }
        changed = image.copy()
        changed[114:196, 1152:1210] = 255
        try:
            result = fast_frame_probe(changed, "unit-fast-action")
            self.assertEqual(result["recommendedAction"], "incremental")
            self.assertIn("action-point-change", result["reasons"])
        finally:
            STATIC_RECOGNITION_CACHE.pop("unit-fast-action", None)

    def test_fast_frame_probe_requests_work_for_player_move_without_ap_change(self):
        image = np.zeros((720, 1280, 3), dtype=np.uint8)
        construction = {"rows": 1, "columns": 3,
                        "nodes": [{"row": 1, "column": value} for value in range(1, 4)],
                        "gridSeed": [300, 300, 101, 101]}
        signature = static_frame_signature(image, construction)
        STATIC_RECOGNITION_CACHE["unit-fast-player"] = {
            "signature": signature, "autoConstructionId": "unit",
            "constructionRanking": {"candidates": [{"id": "unit",
                "gridSeed": construction["gridSeed"]}]},
            "playerScan": {"matches": [{"candidateId": "node:r1c1"}]}
        }
        changed = image.copy()
        changed[276:324, 276:324] = 220
        changed[276:324, 377:425] = 220
        try:
            result = fast_frame_probe(changed, "unit-fast-player")
            self.assertEqual(result["recommendedAction"], "incremental")
            self.assertIn("player-region-change", result["reasons"])
            self.assertNotIn("action-point-change", result["reasons"])
        finally:
            STATIC_RECOGNITION_CACHE.pop("unit-fast-player", None)

    def test_supplied_construction_ranking_skips_duplicate_geometry_pass(self):
        image = np.zeros((720, 1280, 3), dtype=np.uint8)
        encoded = base64.b64encode(cv2.imencode('.jpg', image)[1]).decode('ascii')
        ranking = {"candidates": [{"id": "test-grid", "score": .9,
                                    "gridSeed": [100, 100, 100, 100]}]}
        catalog = [{"id": "test-grid", "rows": 1, "columns": 1,
                    "nodes": [], "edges": []}]
        request = {
            "imageDataUrl": encoded, "normalizeFrame": False,
            "recognizeConstruction": True, "constructionRankingHint": ranking,
            "constructionCatalog": catalog, "autoNodeSemantics": False,
            "autoPlayerGrid": False, "nodeIconMode": "off",
            "recognizeBosses": False, "recognizeCore": False,
            "recognizeNodeMarkers": False, "regions": [],
        }
        with patch.object(native_recognizer, 'rank_constructions',
                          side_effect=AssertionError('geometry was recomputed')):
            result = native_recognizer.process(request)
        self.assertEqual(result["constructionRanking"]["candidates"][0]["id"], "test-grid")
        self.assertEqual(result["timings"]["constructionMs"], 0.0)

    def test_published_vocabulary_accepts_duel_and_distinct_exit_labels(self):
        config = json.loads((Path(__file__).resolve().parents[1]/'config/node-recognition.json').read_text(encoding='utf8'))
        lexicon = sorted({item['displayName'] for item in config['templates']})
        for text in ('狭路相逢', '险路小径', '险路尽头', '险路恶敌'):
            result = resolve_node_text(text,.95,lexicon)
            self.assertTrue(result['accepted'])
            self.assertTrue(result['exact'])
            self.assertEqual(result['prediction'],text)
            self.assertFalse(should_fallback_node(result))

    def test_full_decode_is_invariant_to_padding_crossing_legacy_threshold(self):
        rng = np.random.default_rng(31)
        source = rng.integers(15,240,(1100,1944,3),dtype=np.uint8)
        padded = cv2.copyMakeBorder(source,200,200,400,400,cv2.BORDER_CONSTANT)
        encoded = base64.b64encode(cv2.imencode('.png',padded)[1]).decode('ascii')
        decoded = native_recognizer.decode_image(encoded, full_resolution=True)
        self.assertEqual(decoded.shape,padded.shape)
        np.testing.assert_array_equal(decoded[200:1300,400:2344],source)
        a, _ = native_recognizer.normalize_input_frame(source)
        b, _ = native_recognizer.normalize_input_frame(decoded)
        np.testing.assert_array_equal(a,b)

    def test_source_primary_crops_use_inverse_transform_without_changing_frame_roi(self):
        frame = np.zeros((40,50,3),np.uint8)
        source = np.full((80,100,3),147,np.uint8)
        item = {'id':'node:r1c1','roi':{'x':10,'y':12,'width':20,'height':16}}
        evidence = {'hasText':True,'tightBounds':[2,3,10,12],'horizontalSpan':8}
        with patch.object(native_recognizer,'node_text_evidence',return_value=evidence), \
                patch.object(native_recognizer,'recognize_crops_batch',return_value=[('作战',.99)]) as batch:
            result, _, _, _ = native_recognizer.recognize_node_semantics_batch(
                frame,[item],96,['作战'],original_image=source,
                frame_transform={'frameToSource':[[2,0,0],[0,2,0]]},source_mode='mapped')
        crop = batch.call_args.args[0][0]
        self.assertEqual(crop.shape,(18,16,3))
        self.assertTrue(np.all(crop==147))
        self.assertEqual(result[0]['roi'],item['roi'])
        self.assertEqual(result[0]['sourceTextBounds'],[24,30,40,48])
        self.assertEqual(result[0]['primaryCoordinateSpace'],'source')

    def test_realtopia_core_requires_emergency_visual_evidence(self):
        blank = np.zeros((120, 160, 3), dtype=np.uint8)
        result = [{"id": "node:r1c1", "text": "紧急作战",
                   "roi": {"x": 60, "y": 80, "width": 40, "height": 20}}]
        self.assertIsNone(detect_realtopia_core(blank, result))

    def test_realtopia_core_detects_crossed_halo(self):
        image = np.zeros((120, 160, 3), dtype=np.uint8)
        # BGR red/white crossed halo around the icon centre (roi.y - 31).
        cv2.circle(image, (80, 49), 30, (0, 0, 255), 6)
        cv2.line(image, (50, 19), (110, 79), (0, 0, 255), 6)
        cv2.line(image, (110, 19), (50, 79), (255, 255, 255), 6)
        result = [{"id": "node:r4c3", "text": "紧急作战",
                   "roi": {"x": 60, "y": 80, "width": 40, "height": 20}}]
        detected = detect_realtopia_core(image, result)
        self.assertEqual(detected["nodeId"], "node:r4c3")

    def test_exact_high_confidence_label_skips_fallback_despite_zero_margin(self):
        self.assertFalse(should_fallback_node({
            "accepted": True, "exact": True, "confidence": .97, "margin": 0.0,
        }))

    def test_weak_or_wide_context_label_still_uses_fallback(self):
        weak = {"accepted": True, "exact": True, "confidence": .71, "margin": 0.0}
        self.assertTrue(should_fallback_node(weak))
        strong = {"accepted": True, "exact": True, "confidence": .97, "margin": 0.0}
        self.assertTrue(should_fallback_node(strong, wide_context=True))

    def test_blank_is_class_zero_and_repeats_are_collapsed(self):
        text, confidence = ctc_greedy_decode(
            logits([0, 1, 1, 0, 2, 2, 0]),
            keys=["甲", "乙", "丙", "丁"],
        )
        self.assertEqual(text, "甲乙")
        self.assertGreater(confidence, 0.99)

    def test_key_n_is_model_class_n_plus_one(self):
        text, _ = ctc_greedy_decode(
            logits([3, 0, 4]),
            keys=["甲", "乙", "3", "7"],
        )
        self.assertEqual(text, "37")

    def test_lexicon_ctc_prefers_valid_sequence(self):
        # Model classes are [blank] + keys; the synthetic sequence emits
        # 甲乙 while an invalid/shorter alternative is also in the lexicon.
        output = logits([0, 1, 1, 0, 2, 2, 0], classes=5)
        label, margin, score = ctc_lexicon_decode(
            output, ["甲乙", "甲"], keys=["甲", "乙", "丙", "丁"])
        self.assertEqual(label, "甲乙")
        self.assertGreater(margin, 0.0)
        self.assertTrue(np.isfinite(score))

    def test_batch_preprocess_caps_width_and_uses_neutral_padding(self):
        wide = np.full((20, 100, 3), 127, dtype=np.uint8)
        narrow = np.full((20, 10, 3), 127, dtype=np.uint8)
        batch = preprocess_rec_batch([wide, narrow], max_width=96)
        self.assertEqual(batch.shape, (2, 3, 48, 96))
        self.assertTrue(np.all(batch[1, :, :, 48:] == 0))

    def test_exact_node_text_is_strong_evidence_below_point_nine(self):
        result = resolve_node_text("紧急作战", 0.885, ["作战", "紧急作战", "不期而遇"])
        self.assertTrue(result["accepted"])
        self.assertTrue(result["exact"])
        self.assertEqual(result["prediction"], "紧急作战")

    def test_unique_two_character_stem_resolves_controlled_lexicon(self):
        result = resolve_node_text("诡意", 0.7, ["诡意行商", "秘境行商", "不期而遇"])
        self.assertTrue(result["accepted"])
        self.assertEqual(result["prediction"], "诡意行商")

    def test_native_normalizer_removes_bright_title_bar(self):
        image = np.zeros((750, 1280, 3), dtype=np.uint8)
        image[:30] = 245
        normalized, title_bar = normalize_input_frame(image)
        self.assertEqual(normalized.shape, (720, 1280, 3))
        self.assertEqual(title_bar, 30)

    def test_node_text_prefilter_rejects_blank_and_keeps_clear_ink(self):
        blank = np.zeros((36, 92, 3), dtype=np.uint8)
        ink = blank.copy()
        cv2.putText(ink, "TEST", (4, 27), cv2.FONT_HERSHEY_SIMPLEX, .72,
                    (240, 240, 240), 2, cv2.LINE_AA)
        self.assertFalse(node_text_evidence(blank)["hasText"])
        evidence = node_text_evidence(ink)
        self.assertTrue(evidence["hasText"])
        x0, y0, x1, y1 = evidence["tightBounds"]
        self.assertTrue(np.array_equal(ink[y0:y1, x0:x1],
                                       tight_text_crop(ink, "canny-tight")))

    def test_node_text_prefilter_exposes_adaptive_residual_evidence(self):
        # Low-contrast strokes are the case where a pure Canny gate is most
        # likely to miss a real label.  The adaptive residual branch should
        # expose diagnostics and keep the candidate eligible without relying
        # on a sample name or annotation.
        crop = np.full((36, 92, 3), 82, dtype=np.uint8)
        cv2.putText(crop, "AB", (8, 25), cv2.FONT_HERSHEY_SIMPLEX, .62,
                    (122, 122, 122), 2, cv2.LINE_AA)
        evidence = node_text_evidence(crop)
        self.assertIn("adaptivePixels", evidence)
        self.assertIn("adaptiveSpan", evidence)
        self.assertGreaterEqual(evidence["adaptivePixels"], 0)

    def test_enhanced_text_crop_is_two_x_stroke_preserving_view(self):
        # A compact synthetic label exercises the same path used for severe
        # low-confidence node ROIs.  The helper must not mutate its input and
        # should return a valid colour image with enlarged dimensions.
        crop = np.zeros((24, 68, 3), dtype=np.uint8)
        cv2.putText(crop, "AB", (3, 18), cv2.FONT_HERSHEY_SIMPLEX, .55,
                    (230, 230, 230), 1, cv2.LINE_AA)
        original = crop.copy()
        enhanced = enhanced_text_crop(crop)
        self.assertEqual(crop.shape, original.shape)
        self.assertTrue(np.array_equal(crop, original))
        self.assertEqual(enhanced.ndim, 3)
        self.assertEqual(enhanced.shape[2], 3)
        # Tight Canny localisation may trim a few blank rows/columns before
        # the 2x resize, so compare against a conservative enlargement bound.
        self.assertGreaterEqual(enhanced.shape[0], int(crop.shape[0] * 1.1))
        self.assertGreater(enhanced.shape[1], 20)

    def test_static_signature_ignores_tiny_animation_but_rejects_map_change(self):
        base = np.zeros((720, 1280, 3), dtype=np.uint8)
        base[120:590, 100:1090] = 45
        animated = base.copy()
        animated[300:315, 500:515] = 180
        changed = base.copy()
        changed[120:590, 100:1090] = 170
        base_signature = static_frame_signature(base)
        animated_analysis = static_frame_analysis(base_signature, static_frame_signature(animated))
        changed_analysis = static_frame_analysis(base_signature, static_frame_signature(changed))
        self.assertTrue(static_frame_matches(base_signature, static_frame_signature(animated))[0])
        self.assertFalse(static_frame_matches(base_signature, static_frame_signature(changed))[0])
        self.assertNotEqual(animated_analysis["changeClass"], "major")
        self.assertEqual(changed_analysis["changeClass"], "major")
        self.assertGreater(changed_analysis["differences"]["changedBlockRatio"], .5)

    def test_static_signature_separates_action_counter_from_static_map(self):
        base = np.zeros((720, 1280, 3), dtype=np.uint8)
        base[120:590, 100:1090] = 45
        changed_action = base.copy()
        changed_action[128:176, 1170:1192] = 255
        matches, differences = static_frame_matches(
            static_frame_signature(base), static_frame_signature(changed_action))
        self.assertTrue(matches)
        self.assertGreater(differences["action"], .006)

    def test_static_signature_reports_only_changed_fixed_grid_label(self):
        construction = {"rows": 5, "columns": 7,
                        "nodes": [{"id": "r2c2", "row": 2, "column": 2},
                                  {"id": "r3c4", "row": 3, "column": 4}]}
        base = np.zeros((720, 1280, 3), dtype=np.uint8)
        base[120:590, 100:1090] = 45
        changed = base.copy()
        ox, oy, sx, sy = SEEDS["5x7"]
        cx = round(ox + sx)
        cy = round(oy + sy)
        changed[cy + 20:cy + 42, cx - 35:cx + 35] = 245
        analysis = static_frame_analysis(
            static_frame_signature(base, construction),
            static_frame_signature(changed, construction))
        self.assertTrue(analysis["sceneStable"])
        self.assertFalse(analysis["textStable"])
        self.assertEqual(analysis["changeClass"], "local")
        self.assertEqual(analysis["changedNodeIds"], ["node:r2c2"])

    def test_static_signature_invalidates_player_when_candidate_moves(self):
        construction = {"rows": 5, "columns": 7,
                        "nodes": [{"id": "r2c2", "row": 2, "column": 2},
                                  {"id": "r3c4", "row": 3, "column": 4}]}
        base = np.zeros((720, 1280, 3), dtype=np.uint8)
        ox, oy, sx, sy = SEEDS["5x7"]
        first_x = round(ox + sx)
        first_y = round(oy + sy)
        moved = base.copy()
        moved[first_y - 20:first_y + 20, first_x - 20:first_x + 20] = 255
        analysis = static_frame_analysis(
            static_frame_signature(base, construction),
            static_frame_signature(moved, construction))
        self.assertFalse(analysis["playerStable"])
        self.assertIn("node:r2c2", analysis["changedPlayerIds"])

    def test_static_signature_keeps_player_cache_stable_for_unrelated_action_change(self):
        construction = {"rows": 5, "columns": 7,
                        "nodes": [{"id": "r2c2", "row": 2, "column": 2}]}
        base = np.zeros((720, 1280, 3), dtype=np.uint8)
        changed_action = base.copy()
        changed_action[128:176, 1170:1192] = 255
        analysis = static_frame_analysis(
            static_frame_signature(base, construction),
            static_frame_signature(changed_action, construction))
        self.assertTrue(analysis["playerStable"])
        self.assertEqual(analysis["changedPlayerIds"], [])

    def test_process_reuses_player_scan_then_invalidates_after_grid_change(self):
        construction = {"id": "synthetic", "rows": 5, "columns": 7,
                        "nodes": [{"id": "r2c2", "row": 2, "column": 2}]}
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        frame_ref = [frame]
        scan_calls = []

        def fake_scan(*args, **kwargs):
            scan_calls.append(True)
            return {"matches": [{"candidateId": "f-r2-c2", "score": .9}],
                    "algorithm": "test-player"}

        request = {
            "imageDataUrl": "data:image/png;base64,test",
            "recognizeConstruction": True, "autoNodeSemantics": True,
            "autoPlayerGrid": True, "reuseStaticRecognition": True,
            "staticCacheKey": "test-player-cache",
            "constructionCatalog": [construction],
            "playerTemplates": [{"assetKey": "playerCurrentMarker"}],
            "regions": [], "nodeLexicon": [],
        }
        native_recognizer.STATIC_RECOGNITION_CACHE.pop("test-player-cache", None)
        try:
            with patch.object(native_recognizer, "decode_image",
                              side_effect=lambda _, **kwargs: frame_ref[0]), \
                 patch.object(native_recognizer, "rank_constructions",
                              return_value={"candidates": [{"id": "synthetic"}],
                                            "elapsedMs": 0.0}), \
                 patch.object(native_recognizer, "scan_player_from_frame",
                              side_effect=fake_scan):
                first = native_recognizer.process(request)
                second = native_recognizer.process(request)
                ox, oy, sx, sy = SEEDS["5x7"]
                cx, cy = round(ox + sx), round(oy + sy)
                changed = frame.copy()
                changed[cy - 12:cy + 12, cx - 12:cx + 12] = 255
                frame_ref[0] = changed
                third = native_recognizer.process(request)
        finally:
            native_recognizer.STATIC_RECOGNITION_CACHE.pop("test-player-cache", None)
        self.assertEqual(len(scan_calls), 2)
        self.assertFalse(first["staticCache"]["playerHit"])
        self.assertTrue(second["staticCache"]["playerHit"])
        self.assertTrue(second["playerScan"]["cached"])
        self.assertFalse(third["staticCache"]["playerHit"])
        self.assertIn("node:r2c2", third["staticCache"]["changedPlayerIds"])

    def test_static_signature_uses_public_ids_for_floor_prefixed_catalog(self):
        construction = {"rows": 5, "columns": 7,
                        "nodes": [{"id": "f2-r2-c2", "row": 2, "column": 2}]}
        base = np.zeros((720, 1280, 3), dtype=np.uint8)
        changed = base.copy()
        ox, oy, sx, sy = SEEDS["5x7"]
        cx = round(ox + sx)
        cy = round(oy + sy)
        changed[cy + 20:cy + 42, cx - 35:cx + 35] = 245
        analysis = static_frame_analysis(
            static_frame_signature(base, construction),
            static_frame_signature(changed, construction))
        self.assertEqual(analysis["changedNodeIds"], ["node:r2c2"])

    def test_static_cache_confirms_a_settled_major_scene_on_second_frame(self):
        construction = {"id": "synthetic-major", "rows": 5, "columns": 7,
                        "nodes": [{"id": "r2c2", "row": 2, "column": 2}]}
        base = np.full((720, 1280, 3), 25, dtype=np.uint8)
        changed = np.full((720, 1280, 3), 210, dtype=np.uint8)
        frame_ref = [base]
        request = {
            "imageDataUrl": "data:image/png;base64,test",
            "recognizeConstruction": True, "autoNodeSemantics": True,
            "reuseStaticRecognition": True, "staticCacheKey": "test-major-cache",
            "constructionCatalog": [construction], "regions": [], "nodeLexicon": [],
        }
        native_recognizer.STATIC_RECOGNITION_CACHE.pop("test-major-cache", None)
        try:
            with patch.object(native_recognizer, "decode_image",
                              side_effect=lambda _, **kwargs: frame_ref[0]), \
                 patch.object(native_recognizer, "rank_constructions",
                              return_value={"candidates": [{"id": "synthetic-major"}],
                                            "elapsedMs": 0.0}):
                native_recognizer.process(request)
                frame_ref[0] = changed
                pending = native_recognizer.process(request)
                confirmed = native_recognizer.process(request)
        finally:
            native_recognizer.STATIC_RECOGNITION_CACHE.pop("test-major-cache", None)
        self.assertTrue(pending["staticCache"]["majorSceneChange"])
        self.assertFalse(pending["staticCache"]["majorSceneConfirmed"])
        self.assertTrue(confirmed["staticCache"]["majorSceneChange"])
        self.assertTrue(confirmed["staticCache"]["majorSceneConfirmed"])

    def test_static_cache_rejects_a_single_frame_major_flash(self):
        construction = {"id": "synthetic-flash", "rows": 5, "columns": 7,
                        "nodes": [{"id": "r2c2", "row": 2, "column": 2}]}
        base = np.full((720, 1280, 3), 25, dtype=np.uint8)
        flash = np.full((720, 1280, 3), 210, dtype=np.uint8)
        frame_ref = [base]
        request = {
            "imageDataUrl": "data:image/png;base64,test",
            "recognizeConstruction": True, "autoNodeSemantics": True,
            "reuseStaticRecognition": True, "staticCacheKey": "test-flash-cache",
            "constructionCatalog": [construction], "regions": [], "nodeLexicon": [],
        }
        native_recognizer.STATIC_RECOGNITION_CACHE.pop("test-flash-cache", None)
        try:
            with patch.object(native_recognizer, "decode_image",
                              side_effect=lambda _, **kwargs: frame_ref[0]), \
                 patch.object(native_recognizer, "rank_constructions",
                              return_value={"candidates": [{"id": "synthetic-flash"}],
                                            "elapsedMs": 0.0}):
                native_recognizer.process(request)
                frame_ref[0] = flash
                pending = native_recognizer.process(request)
                frame_ref[0] = base
                recovered = native_recognizer.process(request)
        finally:
            native_recognizer.STATIC_RECOGNITION_CACHE.pop("test-flash-cache", None)
        self.assertTrue(pending["staticCache"]["majorSceneChange"])
        self.assertFalse(recovered["staticCache"]["majorSceneChange"])
        self.assertFalse(recovered["staticCache"]["majorSceneConfirmed"])

    def test_player_grid_scores_use_global_top_two_margin(self):
        result = select_player_best([
            {"candidateId": "a", "assetKey": "playerCurrentMarker", "score": .91},
            {"candidateId": "b", "assetKey": "playerCurrentMarker", "score": .64},
        ])
        self.assertEqual(result[0]["candidateId"], "a")
        self.assertTrue(result[0]["accepted"])
        self.assertAlmostEqual(result[0]["margin"], .27)

    def test_focus_ring_scores_empty_frame_are_safe(self):
        self.assertEqual(_focus_ring_scores(np.zeros((0, 0), dtype=np.uint8), []), {})

    def test_focus_ring_candidate_wins_selection_without_changing_raw_score(self):
        candidates = [
            {"id": "f-r1-c1", "roi": {"x": 100, "y": 100, "width": 116, "height": 140}},
            {"id": "f-r1-c2", "roi": {"x": 260, "y": 100, "width": 116, "height": 140}},
        ]
        prepared = [{"id": "focus", "assetKey": "playerFocus"}]
        with patch.object(opencv_orb_matcher, "_focus_ring_scores",
                          return_value={"f-r1-c1": 1.0, "f-r1-c2": 0.0}), \
             patch.object(opencv_orb_matcher, "match_player_scan",
                          side_effect=lambda gray, item, templates, threshold: [{
                              "candidateId": item["id"], "assetKey": "playerFocus", "score": .60
                          }]):
            result = scan_player_candidates(np.zeros((400, 500), dtype=np.uint8), candidates, prepared)
        self.assertEqual(result[0]["candidateId"], "f-r1-c1")
        self.assertEqual(result[0]["score"], .60)
        self.assertEqual(result[0]["focusRingScore"], 1.0)

    def test_player_templates_are_skipped_by_normal_node_match(self):
        candidate = {"id": "f-r1-c1", "roi": {"x": 0, "y": 0, "width": 32, "height": 32}}
        calls = []

        def fake_pixel(patch, item, template):
            calls.append(template["assetKey"])
            return None

        with patch.object(opencv_orb_matcher, "find_pixel_template", side_effect=fake_pixel):
            match_candidate(np.zeros((32, 32), dtype=np.uint8), candidate, [
                {"id": "node", "assetKey": "nodeBattle"},
                {"id": "player", "assetKey": "playerFocus"},
            ], 200)
        self.assertEqual(calls, ["nodeBattle"])

    def test_node_lexicon_recovers_one_glyph_long_label(self):
        result = resolve_node_text("案急作战", .91,
                                  ["作战", "紧急作战", "不期而遇"])
        self.assertEqual(result["prediction"], "紧急作战")
        self.assertTrue(result["accepted"])

    def test_node_lexicon_recovers_two_noisy_glyphs_in_long_label(self):
        result = resolve_node_text("来知的凶度", .686,
                                  ["未知的凶戾", "未知的诡秘", "安全的角落"])
        self.assertEqual(result["prediction"], "未知的凶戾")
        self.assertTrue(result["accepted"])

    def test_suffix_result_requests_wide_context_review(self):
        result = resolve_node_text("作战", .92,
                                  ["作战", "紧急作战", "不期而遇作战"])
        self.assertEqual(result["prediction"], "作战")
        self.assertTrue(needs_wide_context(result,
                                           ["作战", "紧急作战", "不期而遇作战"]))

    def test_non_suffix_result_does_not_request_wide_context_review(self):
        result = resolve_node_text("商店", .92,
                                  ["商店", "紧急作战", "不期而遇作战"])
        self.assertFalse(needs_wide_context(result,
                                            ["商店", "紧急作战", "不期而遇作战"]))

    def test_short_battle_label_skips_wide_review_but_wide_label_keeps_it(self):
        lexicon = ["作战", "紧急作战", "不期而遇"]
        result = resolve_node_text("作战", .99, lexicon)
        self.assertFalse(should_review_wide_context(
            result, {"horizontalSpan": 38}, lexicon))
        self.assertTrue(should_review_wide_context(
            result, {"horizontalSpan": 68}, lexicon))

    def test_construction_occupancy_topology_rewards_spatially_correct_mask(self):
        rows, columns = 3, 5
        occupied = {(1, 1), (2, 3), (3, 5)}
        features = {}
        for row in range(1, rows + 1):
            for column in range(1, columns + 1):
                features[(rows, columns, row, column)] = {
                    "density": .18 if (row, column) in occupied else .0,
                    "presence": .5,
                }
        correct = {"rows": rows, "columns": columns, "edges": [],
                   "nodes": [{"row": row, "column": column}
                             for row, column in sorted(occupied)]}
        shifted = {"rows": rows, "columns": columns, "edges": [],
                   "nodes": [{"row": 1, "column": 2}, {"row": 2, "column": 4},
                             {"row": 3, "column": 1}]}
        correct_score = score_construction(correct, features, {})
        shifted_score = score_construction(shifted, features, {})
        self.assertGreater(correct_score["occupancyTopology"],
                           shifted_score["occupancyTopology"])
        self.assertGreater(correct_score["score"], shifted_score["score"])

    def test_cached_road_probes_match_dynamic_geometry(self):
        rng = np.random.default_rng(42)
        edges = (rng.random((MAP_ROI[3], MAP_ROI[2])) > .91).astype(np.uint8) * 255
        distance = cv2.distanceTransform((edges == 0).astype(np.uint8), cv2.DIST_L2, 3)
        cached = geometry_cache(4)
        for shape, seed in SEEDS.items():
            rows, columns = map(int, shape.split("x"))
            for row in range(1, rows + 1):
                for column in range(1, columns + 1):
                    for other in ((row, column + 1), (row + 1, column)):
                        if other[0] > rows or other[1] > columns:
                            continue
                        pair = tuple(sorted(((row, column), other)))
                        expected = line_score(
                            edges, distance, center(seed, row, column),
                            center(seed, *other))
                        actual = line_score_from_probes(
                            distance, cached["roads"][(rows, columns, pair)])
                        self.assertAlmostEqual(expected, actual, places=7)

    def test_vectorized_fixed_grid_features_match_individual_scores(self):
        rng = np.random.default_rng(73)
        image = rng.integers(0, 256, (MAP_ROI[3], MAP_ROI[2], 3), dtype=np.uint8)
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        edges = cv2.Canny(gray, 45, 125)
        hsv = cv2.cvtColor(image, cv2.COLOR_BGR2HSV)
        lab = cv2.cvtColor(image, cv2.COLOR_BGR2LAB)
        distance = cv2.distanceTransform((edges == 0).astype(np.uint8), cv2.DIST_L2, 3)
        cached = geometry_cache(4)
        cells = all_cell_features(edges, hsv, lab, cached)
        roads = all_road_features(distance, cached)
        for key, bounds in cached["cells"].items():
            density, presence = local_features_from_bounds(edges, hsv, lab, bounds)
            self.assertAlmostEqual(cells[key]["density"], density, places=7)
            self.assertAlmostEqual(cells[key]["presence"], presence, places=6)
        for key, probes in cached["roads"].items():
            self.assertAlmostEqual(
                roads[key], line_score_from_probes(distance, probes), places=7)


    def test_live_map_presence_requires_independent_corroboration(self):
        ranking = {"candidates": [{"id": "3j", "score": .91}],
                   "floorEvidence": {"status": "unknown"}}
        empty = [{"id": "node:r1c1", "text": "空节点", "confidence": 1.0}]
        self.assertFalse(native_recognizer.map_presence_evidence(ranking, empty)["accepted"])
        nodes = [{"id": f"node:r1c{index}", "text": "作战", "confidence": .8}
                 for index in range(1, 6)]
        self.assertTrue(native_recognizer.map_presence_evidence(ranking, nodes)["accepted"])


if __name__ == "__main__":
    unittest.main()
