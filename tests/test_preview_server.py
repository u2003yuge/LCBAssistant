import unittest
from pathlib import Path

from tools.preview_server import PROJECT_ROOT, safe_template_path


class PreviewServerTest(unittest.TestCase):
    def test_template_path_accepts_only_published_recognition_assets(self):
        assets = list((PROJECT_ROOT / 'assets' / 'nodes' / 'node_color').glob('*.png'))
        self.assertTrue(assets)
        relative = assets[0].relative_to(PROJECT_ROOT).as_posix()
        self.assertEqual(Path(safe_template_path(relative)), assets[0].resolve())
        self.assertIsNone(safe_template_path('recognition/native/paddleocr_recognizer.py'))
        self.assertIsNone(safe_template_path('../outside.png'))


if __name__ == '__main__':
    unittest.main()
