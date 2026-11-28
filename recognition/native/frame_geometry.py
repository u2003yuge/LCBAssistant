"""Pixel-only capture normalization with an invertible coordinate transform."""
import cv2
import numpy as np


def source_crop(image, frame_roi, frame_to_source, local_bounds=None):
    """Map a normalized-frame rectangle to original pixels, clipping once.

    Only axis-aligned scale/translation transforms from normalize_capture are
    supported. Returned bounds are in source pixels, never frame coordinates.
    """
    matrix = np.asarray(frame_to_source, dtype=np.float64)
    if matrix.shape != (2, 3) or not np.isfinite(matrix).all():
        raise ValueError('invalid frameToSource transform')
    if abs(matrix[0, 1]) > 1e-8 or abs(matrix[1, 0]) > 1e-8 or min(matrix[0, 0], matrix[1, 1]) <= 0:
        raise ValueError('source crops require positive scale and translation')
    x, y = frame_roi['x'], frame_roi['y']
    bounds = local_bounds or (0, 0, frame_roi['width'], frame_roi['height'])
    p = matrix @ np.array([[x+bounds[0], x+bounds[2]],
                           [y+bounds[1], y+bounds[3]], [1., 1.]])
    h, w = image.shape[:2]
    x0, y0 = np.maximum(0, np.floor(p[:, 0]+1e-7)).astype(int)
    x1, y1 = np.minimum([w, h], np.ceil(p[:, 1]-1e-7)).astype(int)
    x0, y0 = min(w, x0), min(h, y0)
    x1, y1 = max(x0, x1), max(y0, y1)
    return image[y0:y1, x0:x1], [int(x0), int(y0), int(x1), int(y1)]


def content_bounds(image):
    """Remove only contiguous near-black padding, never interior occluders."""
    height, width = image.shape[:2]
    active = cv2.bitwise_not(cv2.inRange(image, (0, 0, 0), (10, 10, 10)))
    row_counts = cv2.reduce(active, 1, cv2.REDUCE_SUM, dtype=cv2.CV_32S).ravel()
    col_counts = cv2.reduce(active, 0, cv2.REDUCE_SUM, dtype=cv2.CV_32S).ravel()
    rows = np.flatnonzero(row_counts > width*.015*255)
    cols = np.flatnonzero(col_counts > height*.015*255)
    if not len(rows) or not len(cols):
        return (0, 0, width, height)
    x0, x1 = int(cols[0]), int(cols[-1]+1)
    y0, y1 = int(rows[0]), int(rows[-1]+1)
    # A very small bright island is not evidence of a game viewport.
    if (x1-x0)*(y1-y0) < width*height*.30:
        return (0, 0, width, height)
    return x0, y0, x1-x0, y1-y0


def normalize_capture(image, target=(1280, 720)):
    x, y, w, h = content_bounds(image)
    title_bar = 0
    header = image[y:y+min(90,max(1,h//8)),x+w//10:x+w*9//10]
    gray = cv2.cvtColor(header,cv2.COLOR_BGR2GRAY).mean(axis=1)
    saturation = cv2.cvtColor(header,cv2.COLOR_BGR2HSV)[:,:,1].mean(axis=1)
    bright = (gray > 210) & (saturation < 28)
    starts = np.flatnonzero(bright[:12])
    if len(starts):
        last, misses = int(starts[0]), 0
        for row in range(last,len(bright)):
            if bright[row]:
                last, misses = row, 0
            else:
                misses += 1
                if misses >= 4:
                    break
        if 18 <= last+1 <= 70:
            title_bar = last+1
            y, h = y+title_bar,h-title_bar
    crop = image[y:y+h, x:x+w]
    tw, th = target
    scale = min(tw/w, th/h)
    nw, nh = max(1, round(w*scale)), max(1, round(h*scale))
    resized = cv2.resize(crop, (nw, nh), interpolation=(
        cv2.INTER_LANCZOS4 if scale > 1 else cv2.INTER_AREA))
    if scale > 1:
        resized = cv2.addWeighted(resized, 1.10, cv2.GaussianBlur(resized, (0, 0), .65), -.10, 0)
    dx, dy = (tw-nw)//2, (th-nh)//2
    canvas = np.zeros((th, tw, 3), np.uint8)
    canvas[dy:dy+nh, dx:dx+nw] = resized
    matrix = np.array([[nw/w, 0., dx-x*nw/w], [0., nh/h, dy-y*nh/h]])
    return canvas, {'sourceBounds': [x, y, w, h], 'contentRoi': [dx, dy, nw, nh], 'titleBarPixels':title_bar,
                    'sourceToFrame': matrix.tolist(),
                    'frameToSource': cv2.invertAffineTransform(matrix).tolist()}
