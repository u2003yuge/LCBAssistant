"""Experimental video scheduling only; this module never returns node labels.

Stable geometry/static semantics may be reused by a caller within one live
stream, but player/AP observations must still be read on each accepted frame.
"""
import cv2
import numpy as np


class VideoFrameGate:
    def __init__(self, refresh_seconds=1., shape=(320,180)):
        self.refresh_seconds = refresh_seconds
        self.shape = shape
        self.previous = None
        self.last_full = None
        self.source_shape = None
        self.window = cv2.createHanningWindow(shape, cv2.CV_32F)

    def inspect(self, image, timestamp):
        gray = cv2.resize(cv2.cvtColor(image,cv2.COLOR_BGR2GRAY),self.shape,interpolation=cv2.INTER_AREA)
        reset = self.previous is None or image.shape != self.source_shape
        if reset:
            shift, response, change = (0.,0.), 0., 1.
            rectangles = []
        else:
            difference = cv2.absdiff(gray,self.previous)
            changed = (difference > 10).astype(np.uint8)
            change = float(changed.mean())
            rectangles = []
            for y in range(0,self.shape[1],15):
                for x in range(0,self.shape[0],20):
                    if changed[y:y+15,x:x+20].mean() > .03:
                        rectangles.append([x/self.shape[0],y/self.shape[1],20/self.shape[0],15/self.shape[1]])
            shift,response = cv2.phaseCorrelate(self.previous.astype(np.float32),gray.astype(np.float32),self.window)
        moved = response > .25 and np.linalg.norm(shift) > .65
        refresh = reset or moved or change > .18 or timestamp-self.last_full >= self.refresh_seconds
        if refresh:
            self.last_full = timestamp
        self.previous, self.source_shape = gray, image.shape
        return {'mode':'full' if refresh else 'dynamic-and-changed-rois',
                'changedTiles':rectangles,'changeFraction':change,'translation':list(shift),
                'phaseResponse':float(response),'mustReadDynamicFields':True,
                'mayEmitMovement':False}
