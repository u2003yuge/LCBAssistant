import sys
import tempfile
from pathlib import Path
import unittest
from unittest.mock import patch

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from recognition.native.node_marker_recognizer import config, extract_patch, feature_vector, load_model, raw_score, recognize_node_markers


class NodeMarkerRecognizerTests(unittest.TestCase):
    def test_raw_score_follows_predicted_class_not_internal_margin_sign(self):
        samples = np.asarray([[-2.0], [-1.0], [1.0], [2.0]], np.float32)
        labels = np.asarray([0, 0, 1, 1], np.int32)
        model = cv2.ml.SVM_create()
        model.setType(cv2.ml.SVM_C_SVC)
        model.setKernel(cv2.ml.SVM_LINEAR)
        model.train(samples, cv2.ml.ROW_SAMPLE, labels)
        self.assertGreater(raw_score(model, np.asarray([2.0], np.float32)), 0)
        self.assertLess(raw_score(model, np.asarray([-2.0], np.float32)), 0)

    def test_patch_uses_pitch_relative_upper_right_roi(self):
        image = np.zeros((300, 400, 3), np.uint8)
        patch, roi = extract_patch(image, (100, 150), 100)
        self.assertEqual([103, 104, 43, 43], roi)
        self.assertEqual((48, 48, 3), patch.shape)

    def test_feature_contract_is_stable(self):
        feature = feature_vector(np.full((48, 48, 3), 127, np.uint8))
        self.assertEqual((980,), feature.shape)
        self.assertEqual(np.float32, feature.dtype)

    def test_shipped_models_and_identity_limit_are_available(self):
        cfg = config()
        self.assertTrue(any(set(item["ids"]) == {"rogue_6_bubble_02", "rogue_6_bubble_03"}
                            for item in cfg["identityLimits"]))
        result = recognize_node_markers(np.zeros((240, 320, 3), np.uint8), {"node:r1c1": (120, 140)}, 100)
        self.assertTrue(result["available"])
        self.assertEqual("upper-right-hog-luma-chroma@1", result["algorithm"])

    def test_svm_model_loads_from_non_ansi_asset_path(self):
        source = Path(__file__).resolve().parents[1] / "assets/recognition/node_markers/presence_svm.xml"
        with tempfile.TemporaryDirectory(prefix="识别模型-") as temporary:
            asset_root = Path(temporary)
            target = asset_root / "recognition/node_markers/presence_svm.xml"
            target.parent.mkdir(parents=True)
            target.write_bytes(source.read_bytes())
            load_model.cache_clear()
            with patch("recognition.native.node_marker_recognizer.asset_root", return_value=asset_root):
                model = load_model("recognition/node_markers/presence_svm.xml")
            load_model.cache_clear()
            self.assertIsNotNone(model)
            self.assertTrue(model.isTrained())


if __name__ == "__main__":
    unittest.main()
