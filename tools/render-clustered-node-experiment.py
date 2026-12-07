"""Standalone experiment: cluster map ORB keypoints into local node ROIs.

This script is deliberately not imported by the runtime recognizer.  It tests
whether a node-centered crop improves matching against node_color assets while
keeping the raw detector, pixel scores and ORB geometry separately visible.
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
DATA = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT.parent / "outputs" / "3j8-recognition.json"
OUT = Path(sys.argv[2]) if len(sys.argv) > 2 else ROOT.parent / "outputs"
OUT.mkdir(parents=True, exist_ok=True)

data = json.loads(DATA.read_text(encoding="utf-8"))
image_path = Path(data["input"])
source = cv2.imdecode(np.frombuffer(image_path.read_bytes(), dtype=np.uint8), cv2.IMREAD_COLOR)
if source is None:
    raise SystemExit(f"cannot read {image_path}")
crop = data.get("normalized", {}).get("crop", {})
x, y = int(crop.get("x", 0)), int(crop.get("y", 0))
w, h = int(crop.get("width", source.shape[1])), int(crop.get("height", source.shape[0]))
game = cv2.resize(source[max(0, y):min(source.shape[0], y + h), max(0, x):min(source.shape[1], x + w)], (1280, 720), interpolation=cv2.INTER_AREA)
map_x, map_y, map_w, map_h = 79, 95, 1022, 504
map_roi = game[map_y:map_y + map_h, map_x:map_x + map_w]
gray_map = cv2.cvtColor(map_roi, cv2.COLOR_BGR2GRAY)

orb = cv2.ORB_create(nfeatures=2200, fastThreshold=5, edgeThreshold=12, patchSize=31)
scene_keypoints, scene_descriptors = orb.detectAndCompute(gray_map, None)
scene_keypoints = scene_keypoints or []


def cluster_keypoints(keypoints, radius=34.0, min_points=8):
    """DBSCAN-like coordinate clustering with a small spatial hash."""
    if not keypoints:
        return []
    points = np.float32([kp.pt for kp in keypoints])
    radius2 = radius * radius
    cell_size = radius
    buckets = {}
    for index, point in enumerate(points):
        cell = (int(point[0] // cell_size), int(point[1] // cell_size))
        buckets.setdefault(cell, []).append(index)

    def neighbours(index):
        px, py = points[index]
        cx, cy = int(px // cell_size), int(py // cell_size)
        result = []
        for bx in range(cx - 1, cx + 2):
            for by in range(cy - 1, cy + 2):
                for candidate in buckets.get((bx, by), []):
                    dx, dy = points[candidate] - points[index]
                    if dx * dx + dy * dy <= radius2:
                        result.append(candidate)
        return result

    labels = np.full(len(points), -1, dtype=np.int32)
    visited = np.zeros(len(points), dtype=bool)
    cluster_id = 0
    for start in range(len(points)):
        if visited[start]:
            continue
        visited[start] = True
        seeds = neighbours(start)
        if len(seeds) < min_points:
            continue
        labels[start] = cluster_id
        cursor = 0
        while cursor < len(seeds):
            item = seeds[cursor]
            cursor += 1
            if not visited[item]:
                visited[item] = True
                expanded = neighbours(item)
                if len(expanded) >= min_points:
                    for candidate in expanded:
                        if candidate not in seeds:
                            seeds.append(candidate)
            if labels[item] < 0:
                labels[item] = cluster_id
        cluster_id += 1

    clusters = []
    for identifier in range(cluster_id):
        indices = np.flatnonzero(labels == identifier)
        if len(indices) < min_points:
            continue
        coords = points[indices]
        clusters.append({
            "id": len(clusters),
            "keypointIndices": indices.tolist(),
            "count": int(len(indices)),
            "centerX": float(np.mean(coords[:, 0])),
            "centerY": float(np.mean(coords[:, 1])),
            "x0": float(np.min(coords[:, 0])), "y0": float(np.min(coords[:, 1])),
            "x1": float(np.max(coords[:, 0])), "y1": float(np.max(coords[:, 1])),
        })
    return sorted(clusters, key=lambda item: (item["centerY"], item["centerX"]))


def decode(path):
    return cv2.imdecode(np.frombuffer(path.read_bytes(), dtype=np.uint8), cv2.IMREAD_UNCHANGED)


def prepare_template(image):
    if image is None:
        return None
    alpha = None
    if image.ndim == 3 and image.shape[2] == 4:
        alpha = image[:, :, 3]
        ys, xs = np.where(alpha > 8)
        if len(xs):
            image = image[ys.min():ys.max() + 1, xs.min():xs.max() + 1, :3]
            alpha = alpha[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
        else:
            image, alpha = image[:, :, :3], None
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    return {"bgr": image, "gray": gray, "alpha": alpha}


template_dir = ROOT / "assets" / "nodes" / "node_color"
templates = []
for path in sorted(template_dir.glob("*.png")):
    # Player focus/current-marker assets are recognition-only and must never
    # compete with ordinary node semantics.
    if "focus_view" in path.name or "current_marker" in path.name:
        continue
    prepared = prepare_template(decode(path))
    if prepared is not None:
        templates.append({"name": path.name, "path": path, **prepared})


def masked_zncc_at(patch, view, alpha, location):
    """Compute zero-mean normalized correlation only on painted alpha pixels."""
    px, py = location
    height, width = view.shape[:2]
    window = patch[py:py + height, px:px + width].astype(np.float32)
    if window.shape != view.shape:
        return -1.0
    mask = np.ones(view.shape, dtype=np.float32) if alpha is None else (alpha > 8).astype(np.float32)
    if float(mask.sum()) < 16:
        return -1.0
    weight = mask / mask.sum()
    tmean = float((view * weight).sum())
    pmean = float((window * weight).sum())
    tc = (view - tmean) * mask
    pc = (window - pmean) * mask
    denominator = float(np.sqrt((tc * tc).sum() * (pc * pc).sum()))
    return float((tc * pc).sum() / denominator) if denominator > 1e-6 else -1.0


def masked_pixel_score(patch, template, scale):
    source = template["gray"]
    th, tw = source.shape[:2]
    size = (max(12, round(tw * scale)), max(12, round(th * scale)))
    if size[0] > patch.shape[1] or size[1] > patch.shape[0]:
        return None
    view = cv2.resize(source, size, interpolation=cv2.INTER_AREA)
    view_alpha = None
    if template["alpha"] is not None:
        view_alpha = cv2.resize(template["alpha"], size, interpolation=cv2.INTER_AREA)
    # CCOEFF supplies a fast location proposal; the final score is recomputed
    # with alpha weights so transparent RGB garbage cannot dominate the result.
    scores = cv2.matchTemplate(patch, view, cv2.TM_CCOEFF_NORMED)
    _, proposal, _, location = cv2.minMaxLoc(np.nan_to_num(scores, nan=-1.0, posinf=-1.0, neginf=-1.0))
    px, py = int(location[0]), int(location[1])
    score = masked_zncc_at(patch, view, view_alpha, (px, py))
    return float(score), px, py, size, float(proposal)


def orb_local_score(patch, template):
    local_kp, local_des = orb.detectAndCompute(patch, None)
    if local_des is None or template.get("descriptors") is None or len(local_kp) < 4:
        return {"keypoints": len(local_kp or []), "good": 0, "inliers": 0, "score": 0.0}
    pairs = cv2.BFMatcher(cv2.NORM_HAMMING).knnMatch(template["descriptors"], local_des, k=2)
    good = [first for pair in pairs if len(pair) == 2 for first, second in [pair] if first.distance < 0.78 * second.distance]
    inliers = 0
    if len(good) >= 4:
        src = np.float32([template["keypoints"][m.queryIdx].pt for m in good]).reshape(-1, 1, 2)
        dst = np.float32([local_kp[m.trainIdx].pt for m in good]).reshape(-1, 1, 2)
        _, mask = cv2.findHomography(src, dst, cv2.RANSAC, 4.0)
        if mask is not None:
            inliers = int(mask.ravel().sum())
    return {"keypoints": len(local_kp), "good": len(good), "inliers": inliers, "score": inliers / max(1, len(good))}


for item in templates:
    alpha = item["alpha"]
    mask = (alpha > 8).astype(np.uint8) * 255 if alpha is not None else None
    item["keypoints"], item["descriptors"] = orb.detectAndCompute(item["gray"], mask)

start = time.perf_counter()
clusters = cluster_keypoints(scene_keypoints)
cluster_records = []
for cluster in clusters:
    cx, cy = cluster["centerX"], cluster["centerY"]
    side = 128
    x0 = max(0, int(round(cx - side / 2))); y0 = max(0, int(round(cy - side / 2)))
    x1 = min(map_w, x0 + side); y1 = min(map_h, y0 + side)
    x0, y0 = max(0, x1 - side), max(0, y1 - side)
    patch = gray_map[y0:y1, x0:x1]
    candidates = []
    for template in templates:
        pixels = [masked_pixel_score(patch, template, scale) for scale in (.16, .20, .24, .28, .34)]
        pixels = [item for item in pixels if item is not None]
        pixel = max(pixels, key=lambda item: item[0]) if pixels else (0.0, 0, 0, (0, 0), 0.0)
        candidates.append({"template": template["name"], "pixelScore": round(pixel[0], 4), "pixelOffset": [pixel[1], pixel[2]], "pixelSize": list(pixel[3]), "proposalScore": round(pixel[4], 4)})
    candidates.sort(key=lambda item: item["pixelScore"], reverse=True)
    # ORB/RANSAC is intentionally limited to the pixel Top-5. This keeps the
    # experiment bounded and measures whether local crops improve geometric
    # verification, rather than paying 30 full ORB passes per cluster.
    for candidate in candidates[:5]:
        template = next(item for item in templates if item["name"] == candidate["template"])
        candidate["orb"] = orb_local_score(patch, template)
        candidate["combined"] = round(float(.70 * candidate["pixelScore"] + .30 * min(1.0, candidate["orb"]["inliers"] / 8.0)), 4)
    candidates.sort(key=lambda item: item.get("combined", item["pixelScore"]), reverse=True)
    cluster_records.append({"id": cluster["id"], "center": [round(cx, 2), round(cy, 2)], "keypoints": cluster["count"], "roi": {"x": x0, "y": y0, "width": x1 - x0, "height": y1 - y0}, "top3": candidates[:3]})

# Fixed-grid pass: clusters are evidence only.  A cluster is snapped to the
# nearest configured node center, preventing background keypoint islands from
# inventing arbitrary node positions and allowing empty cells to be compared.
grid_records = []
grid_nodes = data.get("map", {}).get("nodes", []) or data.get("observation", {}).get("map", {}).get("nodes", [])
for node in grid_nodes:
    point = node.get("point", {})
    cx = float(point.get("x", 0)) - map_x
    cy = float(point.get("y", 0)) - map_y
    radius = 58.0
    distances = [((item["centerX"] - cx) ** 2 + (item["centerY"] - cy) ** 2, item) for item in clusters]
    nearby = [item for distance, item in distances if distance <= 70.0 ** 2]
    keypoint_count = sum(1 for kp in scene_keypoints if (kp.pt[0] - cx) ** 2 + (kp.pt[1] - cy) ** 2 <= radius ** 2)
    side = 128
    x0 = max(0, int(round(cx - side / 2))); y0 = max(0, int(round(cy - side / 2)))
    x1 = min(map_w, x0 + side); y1 = min(map_h, y0 + side)
    x0, y0 = max(0, x1 - side), max(0, y1 - side)
    patch = gray_map[y0:y1, x0:x1]
    candidates = []
    for template in templates:
        pixels = [masked_pixel_score(patch, template, scale) for scale in (.16, .20, .24, .28, .34)]
        pixels = [item for item in pixels if item is not None]
        pixel = max(pixels, key=lambda item: item[0]) if pixels else (0.0, 0, 0, (0, 0), 0.0)
        candidates.append({"template": template["name"], "pixelScore": round(pixel[0], 4), "pixelOffset": [pixel[1], pixel[2]], "pixelSize": list(pixel[3]), "proposalScore": round(pixel[4], 4)})
    candidates.sort(key=lambda item: item["pixelScore"], reverse=True)
    for candidate in candidates[:5]:
        template = next(item for item in templates if item["name"] == candidate["template"])
        candidate["orb"] = orb_local_score(patch, template)
        candidate["combined"] = round(float(.70 * candidate["pixelScore"] + .30 * min(1.0, candidate["orb"]["inliers"] / 8.0)), 4)
    candidates.sort(key=lambda item: item.get("combined", item["pixelScore"]), reverse=True)
    grid_records.append({
        "id": node.get("id"), "row": node.get("row"), "column": node.get("column"),
        "center": [round(cx, 2), round(cy, 2)], "keypoints": keypoint_count,
        "nearbyClusters": [item["id"] for item in nearby],
        "roi": {"x": x0, "y": y0, "width": x1 - x0, "height": y1 - y0},
        "top3": candidates[:3],
    })
elapsed = (time.perf_counter() - start) * 1000.0

overlay = map_roi.copy()
for cluster, record in zip(clusters, cluster_records):
    rx, ry, rw, rh = record["roi"]["x"], record["roi"]["y"], record["roi"]["width"], record["roi"]["height"]
    cv2.rectangle(overlay, (rx, ry), (rx + rw, ry + rh), (0, 220, 255), 2)
    cv2.circle(overlay, (round(cluster["centerX"]), round(cluster["centerY"])), 4, (0, 0, 255), -1)
    best = record["top3"][0] if record["top3"] else {"template": "unknown", "combined": 0}
    text = f"#{record['id']} kp={record['keypoints']} {best['template'][:18]} {best['combined']:.2f}"
    cv2.putText(overlay, text, (rx, max(14, ry - 4)), cv2.FONT_HERSHEY_SIMPLEX, .38, (255, 255, 255), 1, cv2.LINE_AA)
result = {"algorithm": "ORB keypoints -> spatial DBSCAN-like clustering (r=34,min=8) -> 128px local ROI -> alpha-cropped zero-mean CCOEFF_NORMED + local ORB/RANSAC", "input": str(image_path), "sceneKeypoints": len(scene_keypoints), "clusterCount": len(clusters), "elapsedMs": round(elapsed, 2), "clusters": cluster_records}
(OUT / "3j8-clustered-node-results.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
frame = game.copy(); frame[map_y:map_y + map_h, map_x:map_x + map_w] = overlay
cv2.putText(frame, f"Clustered node experiment | keypoints={len(scene_keypoints)} clusters={len(clusters)} elapsed={elapsed:.1f} ms", (16, 28), cv2.FONT_HERSHEY_SIMPLEX, .55, (255, 255, 255), 2, cv2.LINE_AA)
cv2.putText(frame, "cyan=local ROI, red=cluster core; labels show top combined candidate", (16, 51), cv2.FONT_HERSHEY_SIMPLEX, .42, (190, 230, 255), 1, cv2.LINE_AA)
cv2.imwrite(str(OUT / "3j8-clustered-node-rois.png"), frame)

grid_overlay = map_roi.copy()
for record in grid_records:
    rx, ry = record["roi"]["x"], record["roi"]["y"]
    rw, rh = record["roi"]["width"], record["roi"]["height"]
    color = (80, 220, 80) if record["nearbyClusters"] else (110, 110, 110)
    cv2.rectangle(grid_overlay, (rx, ry), (rx + rw, ry + rh), color, 1)
    cx, cy = round(record["center"][0]), round(record["center"][1])
    cv2.circle(grid_overlay, (cx, cy), 3, (0, 0, 255), -1)
    best = record["top3"][0] if record["top3"] else {"template": "unknown", "combined": 0}
    label = f"{record['row']},{record['column']} kp={record['keypoints']} {best['template'][:12]} {best.get('combined', 0):.2f}"
    cv2.putText(grid_overlay, label, (rx, max(12, ry - 3)), cv2.FONT_HERSHEY_SIMPLEX, .30, (255, 255, 255), 1, cv2.LINE_AA)
grid_frame = game.copy(); grid_frame[map_y:map_y + map_h, map_x:map_x + map_w] = grid_overlay
cv2.putText(grid_frame, f"Fixed-grid snapped clusters | nodes={len(grid_records)} clusters={len(clusters)} elapsed={elapsed:.1f} ms", (16, 28), cv2.FONT_HERSHEY_SIMPLEX, .52, (255, 255, 255), 2, cv2.LINE_AA)
cv2.putText(grid_frame, "green=cluster evidence, gray=no nearby cluster; red=fixed grid center", (16, 51), cv2.FONT_HERSHEY_SIMPLEX, .40, (190, 230, 255), 1, cv2.LINE_AA)
cv2.imwrite(str(OUT / "3j8-clustered-node-grid.png"), grid_frame)
result["gridNodeCount"] = len(grid_records)
result["gridNodes"] = grid_records
(OUT / "3j8-clustered-node-results.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
print(json.dumps({"overlay": str(OUT / "3j8-clustered-node-rois.png"), "gridOverlay": str(OUT / "3j8-clustered-node-grid.png"), "summary": str(OUT / "3j8-clustered-node-results.json"), "sceneKeypoints": len(scene_keypoints), "clusters": len(clusters), "gridNodes": len(grid_records), "elapsedMs": round(elapsed, 2)}, ensure_ascii=False, indent=2))
