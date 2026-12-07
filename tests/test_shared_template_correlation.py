import sys
from pathlib import Path
import unittest

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from recognition.native.shared_template_correlation import CorrelationWindows, template_terms


class CorrelationTests(unittest.TestCase):
    def test_matches_opencv_across_random_constant_and_low_contrast_inputs(self):
        rng = np.random.default_rng(113)
        inputs = [rng.integers(0,256,(81,81),dtype=np.uint8),
                  rng.integers(120,124,(81,81),dtype=np.uint8), np.full((81,81),40,np.uint8)]
        for image in inputs:
            bank = CorrelationWindows(image)
            for shape in ((32,40),(50,62),(14,14),(81,81)):
                for template in (rng.integers(0,256,shape,dtype=np.uint8),np.full(shape,40,np.uint8)):
                    expected=cv2.matchTemplate(image,template,cv2.TM_CCOEFF_NORMED)
                    actual=bank.match(template,template_terms(template))
                    np.testing.assert_allclose(actual,expected,atol=3e-6,rtol=0)
            self.assertEqual(len(bank.windows),4)


if __name__ == '__main__':
    unittest.main()
