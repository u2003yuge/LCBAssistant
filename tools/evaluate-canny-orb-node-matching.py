"""Offline Canny-domain + ORB node matching experiment for one BlackFlow frame.

The matcher never uses annotations during inference. The annotation Markdown is
opened only after all pixel predictions are complete, solely to calculate the
diagnostic score for the selected example.
"""
from __future__ import annotations
import argparse, json, re, time
from pathlib import Path
import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
SEED_3J = (337.5, 144.0, 100.75, 101.0)
MAP_ROI = (79, 95, 1022, 504)
LABELS = {
    "icon_incident.png": "不期而遇", "icon_battle_normal$0.png": "作战", "icon_battle_elite$0.png": "紧急作战",
    "icon_battle_mid_boss_shdbjg.png": "险路恶敌", "icon_battle_mid_boss_shsgzd.png": "险路恶敌", "icon_battle_mid_boss_shwksc$0.png": "险路恶敌",
    "icon_shop$0.png": "诡意行商", "icon_rest.png": "安全的角落", "icon_light.png": "羽瞰点", "icon_wish.png": "得偿所愿",
    "icon_portal.png": "误入奇境", "icon_employ.png": "应急助力", "icon_battle_savage$0.png": "“居民”据点", "icon_expedition$0.png": "先行一步",
    "icon_scrap_shop.png": "秘境行商", "icon_door$0.png": "曲折密道", "icon_hide_battle.png": "未知的凶戾", "icon_hide_invisible$0.png": "未知的诡秘", "icon_empty$0.png": "空节点",
}

def decode(path, flags=cv2.IMREAD_UNCHANGED):
    return cv2.imdecode(np.frombuffer(Path(path).read_bytes(), np.uint8), flags)

def normalize(image):
    h, w = image.shape[:2]; target = 1280 / 720; aspect = w / max(1, h)
    if aspect > target:
        cw = round(h * target); left = max(0, (w - cw) // 2); image = image[:, left:left + cw]
    elif aspect < target:
        ch = round(w / target); top = min(max(0, h - ch), max(0, round((h - ch) * .72))); image = image[top:top + ch]
    return cv2.resize(image, (1280, 720), interpolation=cv2.INTER_AREA)

def edge(image):
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) if image.ndim == 3 else image
    return cv2.Canny(cv2.GaussianBlur(gray, (3, 3), 0), 45, 125)

def crop_alpha(image):
    if image is None: return None
    if image.ndim == 3 and image.shape[2] == 4:
        alpha = image[:, :, 3]; ys, xs = np.where(alpha > 8)
        if len(xs): image = image[ys.min():ys.max()+1, xs.min():xs.max()+1, :3]
        else: image = image[:, :, :3]
    return image

def prep_template(path, size=64):
    image = crop_alpha(decode(path))
    if image is None: return None
    image = cv2.resize(image, (size, size), interpolation=cv2.INTER_AREA)
    return {"name": path.name, "label": LABELS.get(path.name, path.stem), "image": image, "edge": edge(image)}

def orb_score(scene, templ):
    orb = cv2.ORB_create(nfeatures=500, fastThreshold=7)
    k1, d1 = orb.detectAndCompute(scene, None); k2, d2 = orb.detectAndCompute(templ, None)
    if d1 is None or d2 is None or len(k1) < 4 or len(k2) < 4: return {"raw": 0, "ratio": 0, "inliers": 0, "inlierRatio": 0.0}
    pairs = cv2.BFMatcher(cv2.NORM_HAMMING).knnMatch(d2, d1, k=2)
    good = [m for m, n in pairs if m.distance < .78 * n.distance]
    inliers = 0
    if len(good) >= 4:
        src = np.float32([k2[m.queryIdx].pt for m in good]).reshape(-1, 1, 2)
        dst = np.float32([k1[m.trainIdx].pt for m in good]).reshape(-1, 1, 2)
        _, mask = cv2.findHomography(src, dst, cv2.RANSAC, 5.0)
        inliers = int(mask.sum()) if mask is not None else 0
    return {"raw": len(pairs), "ratio": len(good), "inliers": inliers, "inlierRatio": float(inliers / max(1, len(good)))}

def parse_truth(path):
    rows = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.startswith("-"): continue
        text = line[1:].strip()
        if not text: continue
        rows.append([x.strip() for x in text.split("、")])
    return [item for row in rows for item in row]

def main():
    ap = argparse.ArgumentParser(); ap.add_argument("image", type=Path); ap.add_argument("--annotation", type=Path); ap.add_argument("--output", type=Path, default=ROOT.parent / "outputs")
    args = ap.parse_args(); args.output.mkdir(parents=True, exist_ok=True)
    source = normalize(decode(args.image)); ox, oy, sx, sy = SEED_3J
    catalog = json.loads((ROOT / "config" / "map-constructions.json").read_text(encoding="utf-8"))
    construction = next(c for c in catalog["constructions"] if c["id"] == "3j")
    valid = {(n["row"], n["column"]) for n in construction["nodes"]}
    templates = [prep_template(p) for p in sorted((ROOT / "assets" / "nodes" / "node_color").glob("*.png")) if p.name in LABELS]
    templates = [t for t in templates if t]
    started = time.perf_counter(); records = []; overlay = source.copy()
    for row, col in sorted(valid):
        cx, cy = ox + (col - 1) * sx, oy + (row - 1) * sy
        x0, y0, side = max(0, round(cx - 42)), max(0, round(cy - 42)), 84
        patch = source[y0:y0+side, x0:x0+side]
        scene_edge = edge(patch)
        candidates = []
        for templ in templates:
            # Edge-domain NCC: template is smaller than the candidate patch so
            # the center may shift by several pixels without losing the match.
            te = templ["edge"]
            result = cv2.matchTemplate(scene_edge, te, cv2.TM_CCOEFF_NORMED)
            _, edge_value, _, loc = cv2.minMaxLoc(result)
            # Strict edge-domain feature comparison: both scene and template
            # are Canny images. Raw-color ORB is intentionally excluded here.
            edge_orb = orb_score(scene_edge, templ["edge"])
            combined = .72 * float(edge_value) + .28 * min(1.0, edge_orb["inliers"] / 8.0)
            candidates.append({"name": templ["name"], "label": templ["label"], "edge": float(edge_value), "edgeOrb": edge_orb, "score": float(combined), "matchOffset": [int(loc[0]), int(loc[1])]})
        candidates.sort(key=lambda x: x["score"], reverse=True)
        top = candidates[0]; second = candidates[1] if len(candidates) > 1 else {"score": -1}
        edge_ranked = sorted(candidates, key=lambda x: x["edge"], reverse=True)
        orb_ranked = sorted(candidates, key=lambda x: (x["edgeOrb"]["inliers"], x["edgeOrb"]["inlierRatio"], x["edgeOrb"]["ratio"]), reverse=True)
        records.append({"row": row, "column": col, "center": [cx, cy], "top3": candidates[:3], "edgeTop3": edge_ranked[:3], "orbTop3": orb_ranked[:3], "prediction": top["label"], "edgePrediction": edge_ranked[0]["label"], "orbPrediction": orb_ranked[0]["label"], "margin": top["score"] - second["score"]})
        cv2.rectangle(overlay, (x0, y0), (x0+side, y0+side), (0, 220, 80), 2)
        ascii_label = top["name"].replace("icon_", "")[:15]
        cv2.putText(overlay, f"{row},{col} {ascii_label} {top['score']:.2f}", (x0, max(14, y0-3)), cv2.FONT_HERSHEY_SIMPLEX, .30, (255,255,255), 1, cv2.LINE_AA)
    elapsed = (time.perf_counter() - started) * 1000
    annotation = args.annotation or (args.image.parent / f"{args.image.stem}.md")
    evaluation = None
    # Explicitly after inference: annotation is never consulted by matching.
    if annotation.exists():
        truth = parse_truth(annotation); predicted = [r["prediction"] for r in records]
        n = min(len(truth), len(predicted)); correct = sum(a == b for a, b in zip(truth[:n], predicted[:n]))
        edge_correct = sum(records[i]["edgePrediction"] == truth[i] for i in range(n))
        orb_correct = sum(records[i]["orbPrediction"] == truth[i] for i in range(n))
        evaluation = {"truthCount": len(truth), "predictedCount": len(predicted), "pairedCount": n, "combinedTop1Correct": correct, "combinedTop1Accuracy": correct / max(1, n), "combinedTop3Accuracy": sum(any(c["label"] == truth[i] for c in records[i]["top3"]) for i in range(n)) / max(1, n), "cannyTop1Accuracy": edge_correct / max(1, n), "cannyTop3Accuracy": sum(any(c["label"] == truth[i] for c in records[i]["edgeTop3"]) for i in range(n)) / max(1, n), "orbTop1Accuracy": orb_correct / max(1, n), "orbTop3Accuracy": sum(any(c["label"] == truth[i] for c in records[i]["orbTop3"]) for i in range(n)) / max(1, n)}
    out_img = args.output / "3j8-canny-orb-node-overlay.png"; out_json = args.output / "3j8-canny-orb-node-results.json"
    cv2.imwrite(str(out_img), overlay)
    out_json.write_text(json.dumps({"algorithm": "fixed-grid ROI + Canny edge TM_CCOEFF_NORMED + ORB BFMatcher ratio + RANSAC", "templates": len(templates), "nodes": len(records), "elapsedMs": elapsed, "evaluation": evaluation, "records": records}, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"overlay": str(out_img), "results": str(out_json), "templates": len(templates), "nodes": len(records), "elapsedMs": round(elapsed, 2), "evaluation": evaluation}, ensure_ascii=False, indent=2))

if __name__ == "__main__": main()
