"""Diagnostic icon bounds before text recognition; inferred boxes stay explicit."""
import cv2
import numpy as np


def detect_node_regions(image, centers, pitch):
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    edges = cv2.Canny(cv2.GaussianBlur(gray, (3, 3), 0), 40, 110)
    output = {}
    for ident, (cx, cy) in centers.items():
        x0, y0 = int(np.clip(round(cx-.47*pitch), 0, image.shape[1])), int(np.clip(round(cy-.52*pitch), 0, image.shape[0]))
        x1, y1 = int(np.clip(round(cx+.47*pitch), 0, image.shape[1])), int(np.clip(round(cy+.18*pitch), 0, image.shape[0]))
        record = {'searchBox': [x0, y0, x1-x0, y1-y0], 'observedBox': None,
                  'center': [cx, cy], 'status': 'grid-candidate', 'algorithm': 'Canny connected contour near fitted node'}
        if x1 <= x0 or y1 <= y0:
            output[ident] = record
            continue
        patch = cv2.morphologyEx(edges[y0:y1, x0:x1], cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
        contours, _ = cv2.findContours(patch, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        candidates = []
        for contour in contours:
            x, y, w, h = cv2.boundingRect(contour)
            near = x0+x-.08*pitch <= cx <= x0+x+w+.08*pitch and y0+y <= cy <= y0+y+h+.15*pitch
            if near and w >= .06*pitch and h >= .06*pitch and w <= .82*pitch and h <= .65*pitch:
                distance = abs(x0+x+w/2-cx)+abs(y0+y+h/2-(cy-.10*pitch))
                candidates.append((w*h/(pitch*pitch)-distance/pitch, [x0+x, y0+y, w, h]))
        if candidates:
            _, box = max(candidates, key=lambda pair: pair[0])
            record.update(observedBox=box, status='contour-observed')
        output[ident] = record
    return output
