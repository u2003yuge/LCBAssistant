"""Visualize Canny evidence for BlackFlow road connections.

The detector uses only decoded pixels plus an explicitly selected construction
catalog. The catalog supplies candidate grid geometry/edges for diagnostics; no
sample filename, annotation, history, or prior recognition result is used.
"""
from __future__ import annotations
import argparse, json
from pathlib import Path
import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
MAP_ROI = (79, 95, 1022, 504)
SEEDS = {"5x7": (337.5, 144.0, 100.75, 101.0), "5x8": (286.75, 145.0, 100.75, 99.5), "5x10": (121.0, 141.0, 100.75, 100.25), "4x5": (438.0, 194.0, 101.0, 101.0), "3x5": (438.0, 242.0, 101.0, 101.0), "5x6": (387.0, 145.0, 101.0, 100.0)}

def decode(path):
    image = cv2.imdecode(np.frombuffer(Path(path).read_bytes(), np.uint8), cv2.IMREAD_COLOR)
    if image is None: raise ValueError(f"cannot decode {path}")
    return image

def normalize(image):
    h, w = image.shape[:2]; target = 1280 / 720; aspect = w / max(1, h)
    if aspect > target:
        cw = round(h * target); left = max(0, (w - cw) // 2); image = image[:, left:left+cw]
    elif aspect < target:
        ch = round(w / target); top = min(max(0, h-ch), max(0, round((h-ch)*.72))); image = image[top:top+ch]
    return cv2.resize(image, (1280, 720), interpolation=cv2.INTER_AREA)

def point(seed, row, col):
    ox, oy, sx, sy = seed; return np.array([ox + (col-1)*sx, oy + (row-1)*sy], np.float32)

def parse_id(value):
    m = __import__('re').search(r"r(\d+)-c(\d+)$", value)
    return (int(m.group(1)), int(m.group(2))) if m else None

def line_evidence(edges, distance, first, second, width=7, endpoint_margin=22):
    a, b = np.asarray(first, np.float32), np.asarray(second, np.float32)
    delta = b-a; length = float(np.linalg.norm(delta)); direction = delta/max(length, 1e-6)
    normal = np.array([-direction[1], direction[0]], np.float32)
    n = max(8, int(length - 2*endpoint_margin))
    samples = []
    for t in np.linspace(endpoint_margin/length, 1-endpoint_margin/length, n):
        p = a + delta*t
        found = False; best = 999.0
        for off in np.linspace(-width, width, width*2+1):
            q = np.round(p + normal*off).astype(int)
            x, y = int(q[0]), int(q[1])
            if 0 <= x < edges.shape[1] and 0 <= y < edges.shape[0]:
                if edges[y, x] > 0: found = True; best = min(best, abs(float(off)))
        samples.append((found, best))
    support = float(sum(x[0] for x in samples)/max(1,len(samples)))
    distances = [x[1] for x in samples if x[0]]
    proximity = float(1 - min(1, np.mean(distances)/max(1,width))) if distances else 0.0
    # Distance-transform support rewards a continuous thin road, while support
    # keeps isolated particle edges from becoming a connection.
    return {"support": support, "proximity": proximity, "score": .72*support + .28*proximity, "length": length}

def main():
    ap = argparse.ArgumentParser(); ap.add_argument("image", type=Path); ap.add_argument("--construction", default="3j"); ap.add_argument("--output", type=Path, default=ROOT.parent/"outputs")
    args = ap.parse_args(); args.output.mkdir(parents=True, exist_ok=True)
    catalog = json.loads((ROOT/"config"/"map-constructions.json").read_text(encoding="utf-8"))
    construction = next((c for c in catalog["constructions"] if c["id"] == args.construction), None)
    if not construction: raise SystemExit(f"unknown construction {args.construction}")
    seed = SEEDS.get(f"{construction['rows']}x{construction['columns']}")
    if seed is None: raise SystemExit("unsupported grid shape")
    game = normalize(decode(args.image)); x, y, w, h = MAP_ROI; roi = game[y:y+h, x:x+w]
    prefix = args.image.stem.replace(" ", "_")
    gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
    edges = cv2.Canny(cv2.GaussianBlur(gray, (3,3), 0), 45, 125)
    dist = cv2.distanceTransform(255-cv2.threshold(edges, 0, 255, cv2.THRESH_BINARY)[1], cv2.DIST_L2, 3)
    valid = {(n["row"], n["column"]): n for n in construction["nodes"]}
    # Explicitly enumerate all horizontal/vertical adjacent valid pairs. The
    # catalog's edges are used only after inference to color expected vs extra.
    candidates = []
    expected = set()
    for left, right in construction["edges"]:
        a, b = parse_id(left), parse_id(right)
        if a and b: expected.add(tuple(sorted((a,b))))
    for row, col in sorted(valid):
        for other in ((row, col+1), (row+1, col)):
            if other not in valid: continue
            key = tuple(sorted(((row,col), other)))
            pa = point(seed, row, col) - np.array([x,y]); pb = point(seed, *other) - np.array([x,y])
            ev = line_evidence(edges, dist, pa, pb)
            candidates.append({"a": [row,col], "b": list(other), "expected": key in expected, **ev})
    # Use a conservative diagnostic threshold; all raw scores remain in JSON.
    threshold = .34
    detected = [c for c in candidates if c["score"] >= threshold]
    overlay = roi.copy()
    for c in candidates:
        pa = point(seed, *c["a"]).astype(int); pb = point(seed, *c["b"]).astype(int)
        if c["score"] >= threshold:
            color = (0,255,0) if c["expected"] else (0,165,255); thickness = 3
        else:
            color = (0,0,255) if c["expected"] else (80,80,80); thickness = 1
        cv2.line(overlay, tuple(pa), tuple(pb), color, thickness, cv2.LINE_AA)
        cv2.putText(overlay, f"{c['score']:.2f}", tuple(((pa+pb)//2 + np.array([2,-3]))), cv2.FONT_HERSHEY_SIMPLEX, .28, color, 1, cv2.LINE_AA)
    for row,col in valid:
        p = point(seed,row,col).astype(int); cv2.circle(overlay, tuple(p), 13, (255,255,0), 1)
    cv2.putText(overlay, f"Canny road evidence | {args.construction} | green=expected detected orange=extra red=miss", (8,20), cv2.FONT_HERSHEY_SIMPLEX, .45, (255,255,255), 1, cv2.LINE_AA)
    result = {"algorithm":"fixed-grid adjacent pairs + Canny line support/proximity", "construction":args.construction, "threshold":threshold, "candidateEdges":len(candidates), "detectedEdges":len(detected), "expectedEdges":sum(c["expected"] for c in candidates), "expectedDetected":sum(c["expected"] and c["score"]>=threshold for c in candidates), "extraDetected":sum((not c["expected"]) and c["score"]>=threshold for c in candidates), "candidates":candidates}
    image_path = args.output / f"{prefix}-canny-road-connections.png"
    edge_path = args.output / f"{prefix}-canny-road-edge-map.png"
    json_path = args.output / f"{prefix}-canny-road-connections.json"
    cv2.imwrite(str(image_path), overlay)
    cv2.imwrite(str(edge_path), cv2.cvtColor(edges, cv2.COLOR_GRAY2BGR))
    json_path.write_text(json.dumps({**result, "image": str(args.image)}, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({**{k:result[k] for k in ("candidateEdges","detectedEdges","expectedEdges","expectedDetected","extraDetected","threshold")}, "overlay": str(image_path), "results": str(json_path)}, ensure_ascii=False, indent=2))

if __name__ == "__main__": main()
