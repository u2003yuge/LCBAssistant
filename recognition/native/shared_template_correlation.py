"""CCOEFF_NORMED with per-frame window statistics shared by template shape."""
import cv2
import numpy as np


def template_terms(template):
    mean, std = cv2.meanStdDev(template)
    count = template.size
    return float(mean[0, 0]), float(std[0, 0])*np.sqrt(count)


class CorrelationWindows:
    def __init__(self, gray):
        self.gray = gray
        self.sums, self.squares = cv2.integral2(gray, sdepth=cv2.CV_64F, sqdepth=cv2.CV_64F)
        self.windows = {}

    def match(self, template, terms):
        h, w = template.shape
        if template.shape not in self.windows:
            def window(values):
                return values[h:, w:]-values[:-h, w:]-values[h:, :-w]+values[:-h, :-w]
            sums, squares = window(self.sums), window(self.squares)
            variance = np.maximum(squares-sums*sums/template.size, 0)
            deviation = np.sqrt(variance)
            deviation[variance <= np.minimum(.5, 10*np.finfo(np.float32).eps*squares)] = 0
            self.windows[template.shape] = sums, deviation
        mean, norm = terms
        sums, deviation = self.windows[template.shape]
        if norm < np.sqrt(np.finfo(np.float64).eps*template.size):
            return np.ones(sums.shape, np.float32)
        numerator = cv2.matchTemplate(self.gray, template, cv2.TM_CCORR).astype(np.float64)-mean*sums
        denominator = norm*deviation
        magnitude = np.abs(numerator)
        normal = magnitude < denominator
        saturated = (~normal) & (magnitude < denominator*1.125)
        scores = np.zeros(sums.shape, np.float64)
        np.divide(numerator, denominator, out=scores, where=normal)
        scores[saturated] = np.sign(numerator[saturated])
        return scores.astype(np.float32)
