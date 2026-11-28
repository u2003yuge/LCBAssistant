"""Canny/colour fixed-grid construction ranking without sample metadata."""
from __future__ import annotations

import re
import time
import os
from functools import lru_cache

import cv2
import numpy as np

try:
    from .map_registration import registration_anchors, lattice_models, seed_candidates, map_bounds, SEARCH_ROI
except ImportError:
    from map_registration import registration_anchors, lattice_models, seed_candidates, map_bounds, SEARCH_ROI

# Canny/distance transforms are followed immediately by an 8-thread ONNX
# batch. Leaving OpenCV at Windows' logical-core default (24 here) caused
# multi-frame monitoring to oversubscribe the CPU and inflate P95 sharply.
# Keep the limit explicit and allow deployment tuning without source changes.
CV_THREADS = max(1, min(16, int(os.environ.get("LCB_CV_THREADS", "4"))))
cv2.setNumThreads(CV_THREADS)


MAP_ROI = (79, 95, 1022, 504)
SEEDS = {
    "3x5": (438.0, 242.0, 101.0, 101.0), "4x5": (438.0, 194.0, 101.0, 101.0),
    "5x6": (387.0, 145.0, 101.0, 100.0), "5x7": (337.5, 144.0, 100.75, 101.0),
    "5x8": (286.75, 145.0, 100.75, 99.5), "5x9": (236.0, 145.0, 100.75, 100.0),
    "5x10": (121.0, 141.0, 100.75, 100.25),
}
_GEOMETRY_CACHE = {}
_CONSTRUCTION_CACHE = {}


def parse_id(value):
    match = re.search(r"r(\d+)-c(\d+)$", value)
    return (int(match.group(1)), int(match.group(2))) if match else None


def center(seed, row, column, roi=MAP_ROI):
    ox, oy, sx, sy = seed
    return np.array([ox + (column - 1) * sx - roi[0],
                     oy + (row - 1) * sy - roi[1]], np.float32)


def local_density(edges, point, radius=18):
    x, y = np.rint(point).astype(int)
    x0, y0 = max(0, x - radius), max(0, y - radius)
    x1, y1 = min(edges.shape[1], x + radius + 1), min(edges.shape[0], y + radius + 1)
    return float(np.count_nonzero(edges[y0:y1, x0:x1])) / max(1, (x1 - x0) * (y1 - y0))


def local_color_features(hsv, lab, point, radius=18):
    x, y = np.rint(point).astype(int)
    x0, y0 = max(0, x - radius), max(0, y - radius)
    x1, y1 = min(hsv.shape[1], x + radius + 1), min(hsv.shape[0], y + radius + 1)
    h = hsv[y0:y1, x0:x1].astype(np.float32)
    l = lab[y0:y1, x0:x1].astype(np.float32)
    if not h.size:
        return 0.0
    saturation = float(np.mean(h[:, :, 1]) / 255.0)
    value = float(np.mean(h[:, :, 2]) / 255.0)
    chroma = float(np.mean(np.linalg.norm(chroma_channels(l) - 128.0, axis=2)) / 181.0)
    cy, cx = h.shape[0] // 2, h.shape[1] // 2
    inner = h[max(0, cy - 7):cy + 8, max(0, cx - 7):cx + 8, 2]
    ring = np.concatenate((h[:4, :, 2].ravel(), h[-4:, :, 2].ravel(),
                           h[:, :4, 2].ravel(), h[:, -4:, 2].ravel()))
    contrast = float(np.clip((np.mean(inner) - np.mean(ring)) / 80.0 + .5, 0, 1))
    return float(np.clip(.28 * saturation + .22 * value + .25 * chroma + .25 * contrast, 0, 1))


def geometry_cache(sample_step, width=7, margin=22, seeds=None, roi=MAP_ROI):
    """Precompute all frame-independent fixed-grid slices and road probes."""
    dynamic = seeds is not None
    key = (int(sample_step), int(width), int(margin), tuple(roi))
    cached = None if dynamic else _GEOMETRY_CACHE.get(key)
    if cached is not None:
        return cached
    roi_width, roi_height = roi[2], roi[3]
    cells, roads = {}, {}
    offsets = np.arange(-width, width + 1, dtype=np.float32)
    for shape, seed in (seeds or SEEDS).items():
        rows, columns = map(int, shape.split("x"))
        for row in range(1, rows + 1):
            for column in range(1, columns + 1):
                x, y = np.rint(center(seed, row, column, roi)).astype(int)
                cells[(rows, columns, row, column)] = (
                    min(roi_width, max(0, x - 18)), min(roi_height, max(0, y - 18)),
                    min(roi_width, max(0, x + 19)), min(roi_height, max(0, y + 19)))
                for other in ((row, column + 1), (row + 1, column)):
                    if other[0] > rows or other[1] > columns:
                        continue
                    first = center(seed, row, column, roi)
                    second = center(seed, *other, roi=roi)
                    if any(p[0] < 0 or p[1] < 0 or p[0] >= roi_width or p[1] >= roi_height
                           for p in (first, second)):
                        continue
                    direction = second - first
                    length = float(np.linalg.norm(direction))
                    if length <= 2 * margin:
                        continue
                    unit = direction / max(length, 1e-6)
                    normal = np.array([-unit[1], unit[0]], np.float32)
                    positions = np.linspace(
                        margin / length, 1 - margin / length,
                        max(8, int((length - 2 * margin) / sample_step)), dtype=np.float32)
                    points = first[None, :] + positions[:, None] * direction[None, :]
                    probes = np.rint(
                        points[:, None, :] + offsets[None, :, None] * normal).astype(np.int32)
                    xx = np.clip(probes[:, :, 0], 0, roi_width - 1)
                    yy = np.clip(probes[:, :, 1], 0, roi_height - 1)
                    pair = tuple(sorted(((row, column), other)))
                    roads[(rows, columns, pair)] = (yy, xx, offsets)
    cell_keys = tuple(cells)
    cell_bounds = np.asarray([cells[key] for key in cell_keys], dtype=np.int32)
    road_keys = tuple(roads)
    max_samples = max((probes[0].shape[0] for probes in roads.values()), default=1)
    probe_width = 2*width+1
    road_y = np.zeros((len(road_keys), max_samples, probe_width), dtype=np.int32)
    road_x = np.zeros_like(road_y)
    road_valid = np.zeros((len(road_keys), max_samples), dtype=bool)
    road_offsets = np.zeros((len(road_keys), probe_width), dtype=np.float32)
    for index, road_key in enumerate(road_keys):
        yy, xx, offsets = roads[road_key]
        count = yy.shape[0]
        road_y[index, :count] = yy
        road_x[index, :count] = xx
        road_valid[index, :count] = True
        road_offsets[index] = offsets
    cached = {"cells": cells, "roads": roads,
              "cellKeys": cell_keys, "cellBounds": cell_bounds,
              "roadKeys": road_keys, "roadY": road_y, "roadX": road_x,
              "roadValid": road_valid, "roadOffsets": road_offsets}
    if not dynamic:
        _GEOMETRY_CACHE[key] = cached
    return cached


def rect_sums(integral, bounds):
    """Return rectangle sums for an ``x0,y0,x1,y1`` bounds array."""
    x0, y0, x1, y1 = bounds.T
    return (integral[y1, x1] - integral[y0, x1]
            - integral[y1, x0] + integral[y0, x0])


@lru_cache(maxsize=16)
def grid_units(rows, columns):
    cells = tuple((rows, columns, r, c) for r in range(1, rows+1) for c in range(1, columns+1))
    pairs = tuple((rows, columns, ((r, c), other))
                  for _, _, r, c in cells for other in ((r, c+1), (r+1, c))
                  if other[0] <= rows and other[1] <= columns)
    return cells, np.asarray([[c-1, r-1] for _, _, r, c in cells], np.float32), pairs


@lru_cache(maxsize=16)
def grid_endpoints(rows, columns):
    pairs = grid_units(rows, columns)[2]
    endpoints = np.asarray([[[a[1]-1, a[0]-1], [b[1]-1, b[0]-1]]
                            for _, _, (a, b) in pairs], np.float32)
    endpoints.setflags(write=False)
    return endpoints


def registered_geometry(rows, columns, seed, roi, sample_step=4, width=7, margin=22):
    """Broadcast all road probes at once; cache topology, not frame pixels."""
    keys, units, pairs = grid_units(rows, columns)
    origin = np.asarray(seed[:2])-np.asarray(roi[:2])
    spacing = np.asarray(seed[2:])
    points = units*spacing+origin
    centers = np.rint(points).astype(np.int32)
    relative = os.environ.get('LCB_GRID_METRICS', 'legacy') == 'relative'
    factor = min(spacing)/101. if relative else 1.
    radius = max(4, round(18*factor))
    bounds = np.column_stack((centers-radius, centers+radius+1))
    bounds[:, (0, 2)] = np.clip(bounds[:, (0, 2)], 0, roi[2])
    bounds[:, (1, 3)] = np.clip(bounds[:, (1, 3)], 0, roi[3])
    endpoints = grid_endpoints(rows, columns)*spacing+origin
    inside = np.all((endpoints >= 0) & (endpoints < np.asarray(roi[2:])), axis=(1,2))
    endpoints = endpoints[inside]
    road_keys = tuple(k for k, keep in zip(pairs, inside) if keep)
    length = min(spacing)
    if relative:
        width = max(2, round(width*factor))
        margin *= factor
        sample_step = max(1., sample_step*factor)
    margin = min(margin, length*.23)
    t = np.linspace(margin/length, 1-margin/length, max(8, int((length-2*margin)/sample_step)))
    direction = endpoints[:,1]-endpoints[:,0]
    normal = np.column_stack((-direction[:,1], direction[:,0]))/np.linalg.norm(direction, axis=1)[:,None]
    offsets = np.arange(-width,width+1)
    mode = os.environ.get('LCB_ROAD_GEOMETRY', 'split')
    if mode == 'reference':
        probes = np.rint(endpoints[:,0,None,None,:]+t[None,:,None,None]*direction[:,None,None,:]
                         + offsets[None,None,:,None]*normal[:,None,None,:]).astype(np.int32)
        road_y, road_x = probes[:, :, :, 1], probes[:, :, :, 0]
    elif mode == 'split':
        # Same arithmetic order and rounding, without an interleaved XY tensor.
        axes = [np.rint(endpoints[:, 0, axis, None, None]
                        + t[None, :, None]*direction[:, axis, None, None]
                        + offsets[None, None, :]*normal[:, axis, None, None]).astype(np.int32)
                for axis in (0, 1)]
        road_x, road_y = axes
    else:
        raise ValueError('LCB_ROAD_GEOMETRY must be split or reference')
    return {'cellKeys': keys, 'cellBounds': bounds, 'roadKeys': road_keys,
            'innerRadius': max(2, round(7*factor)), 'ringWidth': max(1, round(4*factor)),
            'roadWidth': width, 'roadTolerance': max(.75, 2.25*factor),
            'roadY': np.clip(road_y,0,roi[3]-1),
            'roadX': np.clip(road_x,0,roi[2]-1),
            'roadValid': np.ones(road_y.shape[:2],bool),
            'roadOffsets': np.broadcast_to(offsets,(len(road_keys),len(offsets)))}


def chroma_channels(lab):
    return lab[:, :, 1:3] if os.environ.get('LCB_LAB_CHROMA', 'legacy') == 'ab' else lab[:, :, :2]


def cell_integrals(edges, hsv, lab):
    chroma = chroma_channels(lab).astype(np.float32)-128.
    return (cv2.integral((edges != 0).astype(np.uint8)),
            cv2.integral(hsv[:, :, 1]), cv2.integral(hsv[:, :, 2]),
            cv2.integral(cv2.magnitude(chroma[:, :, 0], chroma[:, :, 1]), sdepth=cv2.CV_64F))


def all_cell_features(edges, hsv, lab, geometry, integrals=None):
    """Compute every fixed-grid cell from shared integral feature planes."""
    bounds = geometry["cellBounds"]
    widths = bounds[:, 2] - bounds[:, 0]
    heights = bounds[:, 3] - bounds[:, 1]
    areas = np.maximum(1, widths * heights).astype(np.float64)

    edge_integral, saturation_integral, value_integral, chroma_integral = (
        integrals if integrals is not None else cell_integrals(edges, hsv, lab))

    density = rect_sums(edge_integral, bounds) / areas
    saturation_mean = rect_sums(saturation_integral, bounds) / areas / 255.0
    value_mean = rect_sums(value_integral, bounds) / areas / 255.0
    chroma_mean = rect_sums(chroma_integral, bounds) / areas / 181.0

    centre_x = bounds[:, 0] + widths // 2
    centre_y = bounds[:, 1] + heights // 2
    inner_radius, ring_width = geometry.get('innerRadius', 7), geometry.get('ringWidth', 4)
    inner = np.column_stack((np.maximum(bounds[:, 0], centre_x - inner_radius),
                             np.maximum(bounds[:, 1], centre_y - inner_radius),
                             np.minimum(bounds[:, 2], centre_x + inner_radius+1),
                             np.minimum(bounds[:, 3], centre_y + inner_radius+1)))
    inner_area = np.maximum(1, (inner[:, 2] - inner[:, 0])
                            * (inner[:, 3] - inner[:, 1])).astype(np.float64)
    inner_mean = rect_sums(value_integral, inner) / inner_area

    top = np.column_stack((bounds[:, 0], bounds[:, 1], bounds[:, 2],
                           np.minimum(bounds[:, 3], bounds[:, 1] + ring_width)))
    bottom = np.column_stack((bounds[:, 0], np.maximum(bounds[:, 1], bounds[:, 3] - ring_width),
                              bounds[:, 2], bounds[:, 3]))
    left = np.column_stack((bounds[:, 0], bounds[:, 1],
                            np.minimum(bounds[:, 2], bounds[:, 0] + ring_width), bounds[:, 3]))
    right = np.column_stack((np.maximum(bounds[:, 0], bounds[:, 2] - ring_width), bounds[:, 1],
                             bounds[:, 2], bounds[:, 3]))
    ring_sum = sum(rect_sums(value_integral, item)
                   for item in (top, bottom, left, right))
    ring_area = sum((item[:, 2] - item[:, 0]) * (item[:, 3] - item[:, 1])
                    for item in (top, bottom, left, right))
    ring_mean = ring_sum / np.maximum(1, ring_area)
    contrast = np.clip((inner_mean - ring_mean) / 80.0 + .5, 0, 1)
    presence = np.clip(.28 * saturation_mean + .22 * value_mean
                       + .25 * chroma_mean + .25 * contrast, 0, 1)
    return {key: {"density": float(density[index]),
                  "presence": float(presence[index]),
                  "visible": bool(widths[index] >= 25 and heights[index] >= 25)}
            for index, key in enumerate(geometry["cellKeys"])}


def construction_geometry(construction):
    """Cache parsed node and road topology for a construction catalog item."""
    rows, columns = int(construction["rows"]), int(construction["columns"])
    valid = tuple(sorted((int(node["row"]), int(node["column"]))
                         for node in construction["nodes"]))
    edge_ids = tuple((str(first), str(second))
                     for first, second in construction.get("edges", []))
    key = (str(construction.get("id", "")), rows, columns, valid, edge_ids)
    cached = _CONSTRUCTION_CACHE.get(key)
    if cached is not None:
        return cached
    valid_set = set(valid)
    expected = set()
    for first, second in edge_ids:
        left, right = parse_id(first), parse_id(second)
        if left and right:
            expected.add(tuple(sorted((left, right))))
    expected_pairs, absent_pairs = [], []
    for row, column in valid:
        for other in ((row, column + 1), (row + 1, column)):
            if other not in valid_set:
                continue
            pair = tuple(sorted(((row, column), other)))
            (expected_pairs if pair in expected else absent_pairs).append(pair)
    all_cells = tuple((row, column) for row in range(1, rows + 1)
                      for column in range(1, columns + 1))
    cached = {"rows": rows, "columns": columns, "valid": valid,
              "invalid": tuple(item for item in all_cells if item not in valid_set),
              "expectedPairs": tuple(expected_pairs),
              "absentPairs": tuple(absent_pairs)}
    _CONSTRUCTION_CACHE[key] = cached
    return cached


def seed_cell_features(edges, hsv, lab, geometries, integrals):
    """Reduce all current-frame candidate rectangles in a single integral pass."""
    mode = os.environ.get('LCB_SEED_CELLS', 'batch')
    if mode == 'reference':
        return [all_cell_features(edges, hsv, lab, geometry, integrals)
                for geometry in geometries]
    if mode != 'batch':
        raise ValueError('LCB_SEED_CELLS must be batch or reference')
    if not geometries:
        return []
    keys = [(index, key) for index, geometry in enumerate(geometries)
            for key in geometry['cellKeys']]
    merged = {'cellKeys': keys,
              'cellBounds': np.concatenate([g['cellBounds'] for g in geometries]),
              'innerRadius': np.concatenate([np.full(len(g['cellKeys']), g.get('innerRadius', 7)) for g in geometries]),
              'ringWidth': np.concatenate([np.full(len(g['cellKeys']), g.get('ringWidth', 4)) for g in geometries])}
    features = all_cell_features(edges, hsv, lab, merged, integrals)
    result = [{} for _ in geometries]
    for (index, key), value in features.items():
        result[index][key] = value
    return result


def all_road_features(edge_distance, geometry, width=7):
    """Score all fixed roads in one padded probe tensor."""
    distances = edge_distance[geometry["roadY"], geometry["roadX"]]
    nearest_indices = np.argmin(distances, axis=2)
    nearest_distances = np.take_along_axis(
        distances, nearest_indices[:, :, None], axis=2)[:, :, 0]
    offsets = np.take_along_axis(
        geometry["roadOffsets"][:, None, :], nearest_indices[:, :, None], axis=2)[:, :, 0]
    nearest = np.abs(offsets)
    valid = geometry["roadValid"]
    width = geometry.get('roadWidth', width)
    hits = (nearest_distances <= geometry.get('roadTolerance', 2.25)) & valid
    valid_count = np.maximum(1, np.count_nonzero(valid, axis=1))
    hit_count = np.count_nonzero(hits, axis=1)
    support = hit_count / valid_count
    nearest_sum = np.sum(np.where(hits, nearest, 0.0), axis=1)
    mean_nearest = np.divide(nearest_sum, hit_count,
                             out=np.zeros_like(nearest_sum), where=hit_count > 0)
    proximity = np.where(hit_count > 0, 1.0 - np.minimum(1.0, mean_nearest / width), 0.0)
    scores = .72 * support + .28 * proximity
    return {key: float(scores[index]) for index, key in enumerate(geometry["roadKeys"])}


def local_features_from_bounds(edges, hsv, lab, bounds):
    x0, y0, x1, y1 = bounds
    edge_crop = edges[y0:y1, x0:x1]
    h = hsv[y0:y1, x0:x1].astype(np.float32)
    l = lab[y0:y1, x0:x1].astype(np.float32)
    density = float(np.count_nonzero(edge_crop)) / max(1, edge_crop.size)
    if not h.size:
        return density, 0.0
    saturation = float(np.mean(h[:, :, 1]) / 255.0)
    value = float(np.mean(h[:, :, 2]) / 255.0)
    chroma = float(np.mean(np.linalg.norm(chroma_channels(l) - 128.0, axis=2)) / 181.0)
    cy, cx = h.shape[0] // 2, h.shape[1] // 2
    inner = h[max(0, cy - 7):cy + 8, max(0, cx - 7):cx + 8, 2]
    ring = np.concatenate((h[:4, :, 2].ravel(), h[-4:, :, 2].ravel(),
                           h[:, :4, 2].ravel(), h[:, -4:, 2].ravel()))
    contrast = float(np.clip((np.mean(inner) - np.mean(ring)) / 80.0 + .5, 0, 1))
    presence = float(np.clip(.28 * saturation + .22 * value + .25 * chroma + .25 * contrast, 0, 1))
    return density, presence


def line_score_from_probes(edge_distance, probes, width=7):
    yy, xx, offsets = probes
    distances = edge_distance[yy, xx]
    nearest_indices = np.argmin(distances, axis=1)
    nearest = np.abs(offsets[nearest_indices])
    hits = distances[np.arange(distances.shape[0]), nearest_indices] <= 2.25
    support = float(np.mean(hits))
    proximity = 1 - min(1, float(np.mean(nearest[hits])) / width) if np.any(hits) else 0.0
    return .72 * support + .28 * proximity


def line_score(edges, edge_distance, first, second, width=7, margin=22):
    first, second = np.asarray(first, np.float32), np.asarray(second, np.float32)
    direction = second - first
    length = float(np.linalg.norm(direction))
    if length <= 2 * margin:
        return 0.0
    unit = direction / max(length, 1e-6)
    normal = np.array([-unit[1], unit[0]], np.float32)
    # A one-pixel probe is useful for offline diagnostics but is redundant on
    # the softly antialiased map roads.  The production default samples every
    # two pixels, cutting the distance-transform lookups roughly in half;
    # ``LCB_CV_LINE_STEP=1`` restores the exhaustive reference path for
    # comparison on unusual captures.
    try:
        sample_step = max(1, int(os.environ.get("LCB_CV_LINE_STEP", "4")))
    except ValueError:
        sample_step = 4
    positions = np.linspace(margin / length, 1 - margin / length,
                            max(8, int((length - 2 * margin) / sample_step)), dtype=np.float32)
    points = first[None, :] + positions[:, None] * direction[None, :]
    offsets = np.arange(-width, width + 1, dtype=np.float32)
    probes = np.rint(points[:, None, :] + offsets[None, :, None] * normal).astype(np.int32)
    xx = np.clip(probes[:, :, 0], 0, edges.shape[1] - 1)
    yy = np.clip(probes[:, :, 1], 0, edges.shape[0] - 1)
    distances = edge_distance[yy, xx]
    nearest_indices = np.argmin(distances, axis=1)
    nearest = np.abs(offsets[nearest_indices])
    hits = distances[np.arange(distances.shape[0]), nearest_indices] <= 2.25
    support = float(np.mean(hits))
    proximity = 1 - min(1, float(np.mean(nearest[hits])) / width) if np.any(hits) else 0.0
    return .72 * support + .28 * proximity


def build_feature_cache(image, map_roi=MAP_ROI):
    x, y, width, height = map_roi
    roi = image[y:y + height, x:x + width]
    gray = geometry_gray(roi)
    # Scale Canny thresholds from the map's high luminance percentile.  A
    # global capture brightness change preserves geometry but fixed thresholds
    # can erase dim roads/nodes.  Clamp the range so particles or a bright HUD
    # cannot make edge detection arbitrarily permissive or strict.
    illumination_scale = float(np.clip(gray_percentiles(gray, (90,))[0] / 95.0, .65, 1.20))
    edges = cv2.Canny(cv2.GaussianBlur(gray, (3, 3), 0),
                      round(45 * illumination_scale), round(125 * illumination_scale))
    edge_distance = cv2.distanceTransform((edges == 0).astype(np.uint8), cv2.DIST_L2, 3)
    hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)
    lab = cv2.cvtColor(roi, cv2.COLOR_BGR2LAB)
    try:
        sample_step = max(1, int(os.environ.get("LCB_CV_LINE_STEP", "4")))
    except ValueError:
        sample_step = 4
    geometry = geometry_cache(sample_step, roi=map_roi)
    # Every cell is a fixed rectangle. Integral planes calculate all of their
    # reductions in one vector operation instead of slicing hundreds of
    # overlapping ROIs and dispatching multiple NumPy means per cell.
    cell_features = all_cell_features(edges, hsv, lab, geometry)

    # All fixed road probes share one padded tensor. A single advanced-index
    # gather and reduction replaces hundreds of tiny Python/NumPy calls.
    roads = all_road_features(edge_distance, geometry)
    return cell_features, roads


def score_construction(construction, cell_features, roads, topology=None):
    topology = topology if topology is not None else construction_geometry(construction)
    rows, columns = topology["rows"], topology["columns"]
    if f"{rows}x{columns}" not in SEEDS:
        return None
    valid_cells = [p for p in topology['valid'] if cell_features[(rows, columns, *p)].get('visible', True)]
    invalid_cells = [p for p in topology['invalid'] if cell_features[(rows, columns, *p)].get('visible', True)]
    if len(valid_cells) < 3:
        return {'score': 0., 'visibleFraction': 0.}
    valid_density = [cell_features[(rows, columns, row, column)]["density"]
                     for row, column in valid_cells]
    valid_presence = [cell_features[(rows, columns, row, column)]["presence"]
                      for row, column in valid_cells]
    invalid_density = [cell_features[(rows, columns, row, column)]["density"]
                       for row, column in invalid_cells]
    invalid_presence = [cell_features[(rows, columns, row, column)]["presence"]
                        for row, column in invalid_cells]
    node_separation = float(np.mean(valid_density)) - float(np.mean(invalid_density) if invalid_density else 0)
    color_separation = float(np.mean(valid_presence)) - float(np.mean(invalid_presence) if invalid_presence else 0)
    separation_score = float(np.clip(.42 + node_separation * 15 + color_separation * .55, 0, 1))
    # Preserve the spatial occupancy pattern instead of reducing all cells to
    # two means.  Mean separation often saturates at 1.0 for two layouts of
    # the same shape (notably 3e/3f), even when one expects nodes at visibly
    # empty grid locations.  The soft edge probability avoids a brittle hard
    # threshold and balances valid-node recall against invalid-cell absence.
    valid_occupancy = np.clip((np.asarray(valid_density) - .02) / .10, 0, 1)
    invalid_occupancy = np.clip((np.asarray(invalid_density) - .02) / .10, 0, 1)
    occupancy_topology = .5 * float(np.mean(valid_occupancy)) + .5 * (
        1.0 - float(np.mean(invalid_occupancy)) if invalid_occupancy.size else 1.0)
    node_score = .55 * separation_score + .45 * occupancy_topology
    expected_scores = [roads[(rows, columns, pair)] for pair in topology["expectedPairs"] if (rows, columns, pair) in roads]
    absent_scores = [roads[(rows, columns, pair)] for pair in topology["absentPairs"] if (rows, columns, pair) in roads]
    road_mean = float(np.mean(expected_scores)) if expected_scores else 0.0
    nonroad_mean = float(np.mean(absent_scores)) if absent_scores else 0.0
    road_score = float(np.clip(.5 + (road_mean - nonroad_mean) * 1.8, 0, 1))
    road_presence = float(np.mean([score >= .34 for score in expected_scores])) if expected_scores else 0.0
    score = .40 * node_score + .40 * road_score + .20 * road_presence - .04 * max(0, 1 - road_presence)
    return {"score": float(score), "nodeScore": node_score,
            "visibleFraction": len(valid_cells)/len(topology['valid']),
            "separationScore": separation_score,
            "occupancyTopology": occupancy_topology,
            "colorSeparation": color_separation, "roadScore": road_score,
            "roadPresence": road_presence, "expectedEdgeMean": road_mean,
            "nonEdgeMean": nonroad_mean}


def prepare_score_masks(topologies):
    """Frame-independent membership, shared by every origin of one grid shape."""
    rows, columns = topologies[0]['rows'], topologies[0]['columns']
    cells = [(r,c) for r in range(1,rows+1) for c in range(1,columns+1)]
    pairs = sorted({pair for t in topologies for key in ('expectedPairs','absentPairs') for pair in t[key]})
    valid = [set(t['valid']) for t in topologies]
    expected = [set(t['expectedPairs']) for t in topologies]
    absent = [set(t['absentPairs']) for t in topologies]
    return {'cellKeys':[(rows,columns,*p) for p in cells],
            'roadKeys':[(rows,columns,pair) for pair in pairs],
            'valid':np.array([[p in t for p in cells] for t in valid],bool),
            'expected':np.array([[p in t for p in pairs] for t in expected],bool),
            'absent':np.array([[p in t for p in pairs] for t in absent],bool)}


def score_construction_batch(masks, cell_features, roads):
    """Same score equation as score_construction, reduced across catalog rows."""
    visible = np.array([cell_features[k].get('visible',True) for k in masks['cellKeys']],bool)
    density = np.array([cell_features[k]['density'] for k in masks['cellKeys']],np.float64)
    presence = np.array([cell_features[k]['presence'] for k in masks['cellKeys']],np.float64)
    valid, invalid = masks['valid'] & visible, ~masks['valid'] & visible
    nvalid = valid.sum(axis=1)
    def means(values, membership):
        return np.sum(values*membership,axis=1)/np.maximum(1,membership.sum(axis=1))
    separation = means(density,valid)-means(density,invalid)
    color = means(presence,valid)-means(presence,invalid)
    separation_score = np.clip(.42+separation*15+color*.55,0,1)
    occupancy = np.clip((density-.02)/.10,0,1)
    topology = .5*means(occupancy,valid)+.5*(1-means(occupancy,invalid))
    node_score = .55*separation_score+.45*topology
    road_visible = np.array([k in roads for k in masks['roadKeys']],bool)
    values = np.array([roads.get(k,0.) for k in masks['roadKeys']],np.float64)
    expected, absent = masks['expected'] & road_visible, masks['absent'] & road_visible
    road_mean, nonroad_mean = means(values,expected),means(values,absent)
    road_score = np.clip(.5+(road_mean-nonroad_mean)*1.8,0,1)
    road_presence = means(values>=.34,expected)
    score = .4*node_score+.4*road_score+.2*road_presence-.04*np.maximum(0,1-road_presence)
    fractions = nvalid/np.maximum(1,masks['valid'].sum(axis=1))
    fields = {'score':score,'nodeScore':node_score,'visibleFraction':fractions,
              'separationScore':separation_score,'occupancyTopology':topology,
              'colorSeparation':color,'roadScore':road_score,'roadPresence':road_presence,
              'expectedEdgeMean':road_mean,'nonEdgeMean':nonroad_mean}
    return [({k:float(v[i]) for k,v in fields.items()} if nvalid[i]>=3
             else {'score':0.,'visibleFraction':0.}) for i in range(len(nvalid))]


def rank_constructions(image, constructions, limit=3, floor_hint=None):
    started = time.perf_counter()
    mode = os.environ.get('LCB_GRID_MODE', 'adaptive')
    if mode == 'adaptive':
        return rank_registered_constructions(image, constructions, limit, started, floor_hint)
    cells, roads = build_feature_cache(image, SEARCH_ROI if mode == 'expanded' else MAP_ROI)
    ranked = []
    for construction in constructions:
        value = score_construction(construction, cells, roads)
        if value is not None:
            ranked.append({"id": construction["id"], "floor": construction.get("floor"),
                           "rows": construction["rows"], "columns": construction["columns"], **value})
    ranked.sort(key=lambda item: item["score"], reverse=True)
    for index, item in enumerate(ranked):
        next_score = ranked[index + 1]["score"] if index + 1 < len(ranked) else 0.0
        item["margin"] = item["score"] - next_score
        item["marginFromBest"] = ranked[0]["score"] - item["score"]
        item["ambiguous"] = index == 0 and (item["score"] < .50 or item["margin"] < .035)
    return {"candidates": ranked[:limit],
            "elapsedMs": round((time.perf_counter() - started) * 1000, 2),
            "algorithm": "fixed-grid Canny/Chamfer roads + node edge/colour occupancy"}


def gray_percentiles(gray, quantiles):
    """Exact linear percentiles of uint8 data using its 256-bin histogram."""
    if gray.dtype != np.uint8 or gray.ndim != 2 or not gray.size:
        raise ValueError('gray_percentiles requires a nonempty uint8 plane')
    histogram = cv2.calcHist([gray], [0], None, [256], [0,256]).ravel()
    cumulative = np.cumsum(histogram, dtype=np.float64)
    ranks = (gray.size-1)*np.asarray(quantiles,dtype=np.float64)/100.
    lower = np.floor(ranks).astype(np.int64)
    fraction = ranks-lower
    a = np.searchsorted(cumulative,lower,side='right')
    b = np.searchsorted(cumulative,np.ceil(ranks).astype(np.int64),side='right')
    return a+(b-a)*fraction


def geometry_gray(image):
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    if os.environ.get('LCB_GEOMETRY_CONTRAST', 'percentile') == 'percentile':
        low, high = gray_percentiles(gray, (2, 98))
        if high-low > 12:
            table = np.clip((np.arange(256,dtype=np.float32)-low)*255./(high-low),0,255).astype(np.uint8)
            gray = cv2.LUT(gray, table)
    return gray


def rank_registered_constructions(image, constructions, limit, started, floor_hint=None):
    anchors = registration_anchors(image)
    models = lattice_models(anchors, image.shape)
    x, y, width, height = SEARCH_ROI
    roi = image[y:y+height, x:x+width]
    gray = geometry_gray(roi)
    illumination = float(np.clip(gray_percentiles(gray, (90,))[0]/95., .65, 1.20))
    edges = cv2.Canny(cv2.GaussianBlur(gray, (3, 3), 0),
                     round(45*illumination), round(125*illumination))
    distance = cv2.distanceTransform((edges == 0).astype(np.uint8), cv2.DIST_L2, 3)
    hsv, lab = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV), cv2.cvtColor(roi, cv2.COLOR_BGR2LAB)
    integrals = cell_integrals(edges, hsv, lab)
    points = np.asarray([a['center'] for a in anchors], np.float32).reshape(-1, 2)
    ranked = {}
    scoring = os.environ.get('LCB_CONSTRUCTION_SCORING','vector')
    if scoring not in {'vector','reference'}:
        raise ValueError('LCB_CONSTRUCTION_SCORING must be vector or reference')
    for shape, legacy in SEEDS.items():
        rows, columns = map(int, shape.split('x'))
        catalog = [c for c in constructions if c['rows'] == rows and c['columns'] == columns]
        if not catalog:
            continue
        topologies = [construction_geometry(c) for c in catalog]
        masks = prepare_score_masks(topologies) if scoring == 'vector' else None
        valid_sets = [{(column-1,row-1) for row,column in t['valid']} for t in topologies]
        partial_mode = os.environ.get('LCB_PARTIAL_GRID', 'auto')
        # A readable title expands proposals for that floor, without excluding
        # other floors or letting a half-pitch full grid suppress a larger crop.
        retain_scales = (floor_hint is not None and any(c.get('floor') == floor_hint for c in catalog)
                         and os.environ.get('LCB_FLOOR_PARTIAL_SCALES','1') == '1')
        seeds = list(seed_candidates(models, rows, columns, legacy, anchors,
                                    partial='auto' if partial_mode == 'auto' else partial_mode == '1',
                                    retain_scales=retain_scales))
        geometries = [registered_geometry(rows, columns, seed, SEARCH_ROI) for seed in seeds]
        features = seed_cell_features(edges, hsv, lab, geometries, integrals)
        for seed, geometry, cells in zip(seeds, geometries, features):
            roads = all_road_features(distance, geometry)
            slots = np.rint((points-np.asarray(seed[:2])) / np.asarray(seed[2:])).astype(int)
            residual = np.linalg.norm(points - np.asarray(seed[:2])-slots*np.asarray(seed[2:]), axis=1)
            values = (score_construction_batch(masks,cells,roads) if masks is not None else
                      [score_construction(c,cells,roads,t) for c,t in zip(catalog,topologies)])
            for construction, value, valid in zip(catalog,values,valid_sets):
                explained = [tuple(slot) in valid and error < 7 for slot, error in zip(slots, residual)]
                coverage = float(np.mean(explained)) if explained else 0.
                value['visualScore'] = value['score']
                # A small sub-map must explain anchors outside its own grid too.
                value['score'] = .72*value['score'] + .28*coverage if models else value['score']
                value['score'] -= .10*(1-value.get('visibleFraction', 1.))
                value['anchorCoverage'] = coverage
                item = {'id': construction['id'], 'floor': construction.get('floor'),
                        'rows': rows, 'columns': columns, 'gridSeed': list(seed),
                        'mapRoi': map_bounds(seed, rows, columns, image.shape), **value}
                if item['score'] > ranked.get(item['id'], {}).get('score', -1):
                    ranked[item['id']] = item
    candidates = sorted(ranked.values(), key=lambda item: item['score'], reverse=True)
    for index, item in enumerate(candidates):
        following = candidates[index+1]['score'] if index+1 < len(candidates) else 0.
        item['margin'] = item['score']-following
        item['marginFromBest'] = candidates[0]['score']-item['score']
        item['ambiguous'] = index == 0 and (item['score'] < .50 or item['margin'] < .035
                                            or item.get('visibleFraction', 1.) < .75)
    return {'candidates': candidates[:limit], 'searchRoi': list(SEARCH_ROI),
            'registration': {'anchors': anchors, 'models': models,
                             'status': 'registered' if models else 'legacy-fallback'},
            'elapsedMs': round((time.perf_counter()-started)*1000, 2),
            'algorithm': 'empty-template lattice registration + Canny/Chamfer topology'}
