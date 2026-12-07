"""Clean MAA-style BlackFlow perception experiment.

The matcher builds one score atlas per template, then queries that atlas at a
fixed grid. Empty/current/special/ordinary roles are kept separate. Ordinary
semantic OCR is represented as a replaceable hook; this diagnostic uses the
ordinary compact templates only as a visual proxy and labels that fact.

The script never reads annotations, sample names, localStorage or prior
results while matching. It is intentionally not imported by the runtime.
"""
from __future__ import annotations
import argparse, json, time
from pathlib import Path
import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
SEEDS = {
    "3x5": (438.0, 242.0, 101.0, 101.0),
    "4x5": (438.0, 194.0, 101.0, 101.0),
    "5x6": (387.0, 145.0, 101.0, 100.0),
    "5x7": (337.5, 144.0, 100.75, 101.0),
    "5x8": (286.75, 145.0, 100.75, 99.5),
    "5x9": (236.0, 145.0, 100.75, 100.0),
    "5x10": (121.0, 141.0, 100.75, 100.25),
}
MAP_ROI = (79, 95, 1022, 504)

def decode(path: Path, flags=cv2.IMREAD_UNCHANGED):
    return cv2.imdecode(np.frombuffer(path.read_bytes(), np.uint8), flags)

def normalize(image):
    h, w = image.shape[:2]
    target = 1280 / 720
    aspect = w / max(1, h)
    if aspect > target:
        crop_w = round(h * target)
        image = image[:, max(0, (w - crop_w) // 2):max(0, (w - crop_w) // 2) + crop_w]
    elif aspect < target:
        crop_h = round(w / target)
        y = min(max(0, h - crop_h), max(0, round((h - crop_h) * .72)))
        image = image[y:y + crop_h]
    return cv2.resize(image, (1280, 720), interpolation=cv2.INTER_AREA)

def load_manifest():
    manifest = ROOT.parent / "MaaAssistantArknights-dev-v2" / "MaaAssistantArknights-dev-v2" / "resource" / "roguelike" / "BlackFlow" / "map_perception" / "templates" / "manifest.json"
    return json.loads(manifest.read_text(encoding="utf-8"))

def load_catalog():
    path = ROOT / "config" / "map-constructions.json"
    return json.loads(path.read_text(encoding="utf-8"))

def role(entry):
    value = entry.get("role", "ordinary")
    if entry.get("node_type") == "empty" or value == "empty": return "empty"
    if entry.get("node_type") == "current_marker" or value == "current_marker": return "current"
    if value == "node_marker": return "marker"
    if value == "special": return "special"
    return "ordinary"

def load_templates(manifest):
    source_root = ROOT.parent / "MaaAssistantArknights-dev-v2" / "MaaAssistantArknights-dev-v2" / "resource" / "template" / "Roguelike" / "BlackFlow"
    loaded = []
    for entry in manifest.get("templates", []):
        if role(entry) == "marker":
            continue
        path = source_root / Path(entry["file"]).name
        image = decode(path)
        if image is None:
            continue
        if image.ndim == 3:
            image = cv2.cvtColor(image[:, :, :3], cv2.COLOR_BGR2GRAY)
        loaded.append({"name": Path(entry["file"]).name, "displayName": entry.get("display_name", ""), "nodeType": entry.get("node_type", ""), "role": role(entry), "threshold": float(entry.get("threshold", .8)), "image": image})
    return loaded

def build_atlas(gray, map_roi, templates):
    x, y, w, h = map_roi
    source = gray[y:y + h, x:x + w]
    atlas = {}
    for item in templates:
        templ = item["image"]
        if templ.shape[0] > source.shape[0] or templ.shape[1] > source.shape[1]:
            continue
        score = cv2.matchTemplate(source, templ, cv2.TM_CCOEFF_NORMED)
        atlas[item["name"]] = {"score": score, "size": (templ.shape[1], templ.shape[0]), "origin": (x, y)}
    return atlas

def query_near(atlas_item, center, radius=18):
    if not atlas_item:
        return {"score": -1.0, "x": 0, "y": 0}
    score = atlas_item["score"]
    tw, th = atlas_item["size"]
    # score atlas coordinates are local to MAP_ROI; grid centers are absolute
    # normalized-frame coordinates. Keeping this conversion in one place
    # prevents the historical one-cell/one-ROI offset bug.
    ox, oy = atlas_item.get("origin", (0, 0))
    cx, cy = center[0] - ox, center[1] - oy
    left = max(0, round(cx - tw / 2 - radius)); top = max(0, round(cy - th / 2 - radius))
    right = min(score.shape[1] - 1, round(cx - tw / 2 + radius)); bottom = min(score.shape[0] - 1, round(cy - th / 2 + radius))
    if right < left or bottom < top:
        return {"score": -1.0, "x": 0, "y": 0}
    region = score[top:bottom + 1, left:right + 1]
    _, value, _, location = cv2.minMaxLoc(region)
    px, py = left + location[0], top + location[1]
    return {"score": float(value), "x": int(px), "y": int(py), "width": tw, "height": th}

def parse_args():
    parser = argparse.ArgumentParser()
    parser.add_argument("image", type=Path)
    parser.add_argument("--construction", default="3j")
    parser.add_argument("--output", type=Path, default=ROOT.parent / "outputs")
    return parser.parse_args()

args = parse_args()
catalog = load_catalog()
construction = next((item for item in catalog.get("constructions", []) if item.get("id") == args.construction), None)
if construction is None:
    raise SystemExit(f"unknown construction id: {args.construction}")
rows, columns = int(construction["rows"]), int(construction["columns"])
seed = SEEDS.get(f"{rows}x{columns}")
if seed is None:
    raise SystemExit(f"unsupported grid shape: {rows}x{columns}")
ox, oy, sx, sy = seed
valid_cells = {(int(node["row"]), int(node["column"])) for node in construction.get("nodes", [])}
args.output.mkdir(parents=True, exist_ok=True)
source = decode(args.image, cv2.IMREAD_COLOR)
game = normalize(source)
gray = cv2.cvtColor(game, cv2.COLOR_BGR2GRAY)
templates = load_templates(load_manifest())
started = time.perf_counter()
atlas = build_atlas(gray, MAP_ROI, templates)
by_role = {key: [item for item in templates if item["role"] == key] for key in ("empty", "current", "special", "ordinary")}
records = []
for row in range(rows):
    for column in range(columns):
        center = (ox + column * sx, oy + row * sy)
        is_valid = (row + 1, column + 1) in valid_cells
        if not is_valid:
            records.append({"row": row + 1, "column": column + 1, "center": [round(center[0], 2), round(center[1], 2)], "validCell": False, "decision": {"kind": "hole", "source": "construction-mask", "accepted": True, "score": 1.0, "margin": 1.0}})
            continue
        empty = max((query_near(atlas.get(item["name"]), center, 10) for item in by_role["empty"]), key=lambda item: item["score"], default={"score": -1})
        special = []
        for item in by_role["special"]:
            hit = query_near(atlas.get(item["name"]), center, 20)
            special.append({"name": item["name"], "displayName": item["displayName"], "nodeType": item["nodeType"], **hit})
        special.sort(key=lambda item: item["score"], reverse=True)
        ordinary = []
        for item in by_role["ordinary"]:
            hit = query_near(atlas.get(item["name"]), center, 14)
            ordinary.append({"name": item["name"], "displayName": item["displayName"], "nodeType": item["nodeType"], **hit})
        ordinary.sort(key=lambda item: item["score"], reverse=True)
        best_special = special[0] if special else {"score": -1}
        best_ordinary = ordinary[0] if ordinary else {"score": -1}
        # MAA's clean precedence: special > OCR/ordinary > empty > null.
        if best_special["score"] >= .55:
            decision = {"kind": best_special.get("displayName") or best_special.get("nodeType"), "source": "special-template", "accepted": True, "score": best_special["score"]}
        elif best_ordinary["score"] >= .55 and best_ordinary["score"] - empty["score"] >= .035:
            decision = {"kind": best_ordinary.get("displayName") or best_ordinary.get("nodeType"), "source": "ordinary-template-proxy", "accepted": True, "score": best_ordinary["score"], "ocrHook": "ordinary-template-proxy-not-ocr"}
        elif empty["score"] >= .50:
            decision = {"kind": "空节点", "source": "empty-template", "accepted": True, "score": empty["score"]}
        else:
            decision = {"kind": "unknown", "source": "no-valid-evidence", "accepted": False, "score": max(best_ordinary["score"], empty["score"])}
        margin = best_ordinary["score"] - (ordinary[1]["score"] if len(ordinary) > 1 else -1)
        records.append({"row": row + 1, "column": column + 1, "center": [round(center[0], 2), round(center[1], 2)], "validCell": True, "emptyScore": round(empty["score"], 4), "ordinaryTop3": ordinary[:3], "specialTop3": special[:3], "decision": {**decision, "margin": round(margin, 4)}})

# Current-position evidence is an independent scan. It is intentionally not
# part of ordinary node competition: after locating the marker, it is snapped
# to the nearest valid fixed-grid cell and only that cell is annotated.
current_hits = []
for item in by_role["current"]:
    score_map = atlas.get(item["name"])
    if score_map is None:
        continue
    _, value, _, location = cv2.minMaxLoc(score_map["score"])
    tw, th = score_map["size"]
    px, py = location
    ox0, oy0 = score_map.get("origin", (0, 0))
    current_hits.append({"name": item["name"], "score": float(value), "center": [float(px + ox0 + tw / 2), float(py + oy0 + th / 2)], "threshold": item["threshold"]})
current_hits.sort(key=lambda hit: hit["score"], reverse=True)
player = {"status": "unknown", "score": -1.0, "grid": None, "evidence": current_hits[:3]}
if current_hits:
    hit = current_hits[0]
    candidates = [{"row": r, "column": c, "distance": float(np.hypot(hit["center"][0] - (ox + (c - 1) * sx), hit["center"][1] - (oy + (r - 1) * sy)))} for r, c in valid_cells]
    candidates.sort(key=lambda x: x["distance"])
    if candidates and hit["score"] >= hit["threshold"]:
        nearest = candidates[0]
        player = {"status": "accepted", "score": hit["score"], "grid": {"row": nearest["row"], "column": nearest["column"]}, "distancePx": nearest["distance"], "evidence": current_hits[:3]}
elapsed = (time.perf_counter() - started) * 1000

overlay = game.copy()
mx, my, _, _ = MAP_ROI
for item in records:
    cx, cy = item["center"]
    x0, y0 = round(cx - 42), round(cy - 42)
    if not item.get("validCell", True):
        color = (70, 70, 70)
    else:
        color = (0, 210, 80) if item["decision"]["accepted"] else (0, 170, 220)
    cv2.rectangle(overlay, (x0, y0), (x0 + 84, y0 + 84), color, 2)
    label = f"{item['row']},{item['column']} {item['decision']['kind']} {item['decision']['score']:.2f}"
    cv2.putText(overlay, label, (x0, max(14, y0 - 4)), cv2.FONT_HERSHEY_SIMPLEX, .34, (255, 255, 255), 1, cv2.LINE_AA)
cv2.putText(overlay, f"MAA clean atlas | {args.construction} {rows}x{columns} | templates={len(templates)} | {elapsed:.1f} ms", (16, 28), cv2.FONT_HERSHEY_SIMPLEX, .52, (255, 255, 255), 2, cv2.LINE_AA)
cv2.putText(overlay, "green=accepted, cyan=unknown; ordinary semantic is a visual proxy until row OCR is connected", (16, 51), cv2.FONT_HERSHEY_SIMPLEX, .38, (190, 230, 255), 1, cv2.LINE_AA)
if player.get("grid"):
    pr, pc = player["grid"]["row"], player["grid"]["column"]
    pcx, pcy = ox + (pc - 1) * sx, oy + (pr - 1) * sy
    cv2.circle(overlay, (round(pcx), round(pcy)), 18, (0, 255, 255), 3)
    cv2.putText(overlay, f"PLAYER {pr},{pc} {player['score']:.2f}", (round(pcx - 38), round(pcy - 24)), cv2.FONT_HERSHEY_SIMPLEX, .38, (0, 255, 255), 1, cv2.LINE_AA)
result = {"algorithm": "MAA-style one-pass score atlas + fixed-grid validity mask + role-separated special/ordinary/empty/current precedence", "input": str(args.image), "construction": args.construction, "grid": {"rows": rows, "columns": columns, "origin": [ox, oy], "spacing": [sx, sy], "validCells": len(valid_cells), "holeCells": rows * columns - len(valid_cells)}, "templateCount": len(templates), "atlasCount": len(atlas), "elapsedMs": round(elapsed, 2), "ordinarySemanticMode": "visual-proxy; replace with row OCR", "player": player, "nodes": records}
(args.output / f"{args.construction}-maa-clean-results.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
cv2.imwrite(str(args.output / f"{args.construction}-maa-clean-overlay.png"), overlay)
print(json.dumps({"overlay": str(args.output / f"{args.construction}-maa-clean-overlay.png"), "summary": str(args.output / f"{args.construction}-maa-clean-results.json"), "templates": len(templates), "atlas": len(atlas), "elapsedMs": round(elapsed, 2)}, ensure_ascii=False, indent=2))
