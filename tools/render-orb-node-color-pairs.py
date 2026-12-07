"""Compare 3j_8 against every node_color PNG with explicit ORB diagnostics."""
from __future__ import annotations
import json, sys
from pathlib import Path
import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
DATA = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT.parent / "outputs" / "3j8-recognition.json"
OUT = Path(sys.argv[2]) if len(sys.argv) > 2 else ROOT.parent / "outputs"
OUT.mkdir(parents=True, exist_ok=True)
data = json.loads(DATA.read_text(encoding="utf-8"))
image_path = Path(data["input"])
raw = np.frombuffer(image_path.read_bytes(), dtype=np.uint8)
source = cv2.imdecode(raw, cv2.IMREAD_COLOR)
if source is None: raise SystemExit(f"cannot read {image_path}")
crop = data.get("normalized", {}).get("crop", {})
x, y = int(crop.get("x", 0)), int(crop.get("y", 0)); w, h = int(crop.get("width", source.shape[1])), int(crop.get("height", source.shape[0]))
game = cv2.resize(source[max(0,y):min(source.shape[0], y+h), max(0,x):min(source.shape[1], x+w)], (1280,720), interpolation=cv2.INTER_AREA)
map_roi = game[95:599, 79:1101]
gray_scene = cv2.cvtColor(map_roi, cv2.COLOR_BGR2GRAY)
orb = cv2.ORB_create(nfeatures=1800, fastThreshold=5, edgeThreshold=12)
scene_kp, scene_des = orb.detectAndCompute(gray_scene, None)
kp_frame = game.copy(); kp_view = cv2.drawKeypoints(map_roi, scene_kp or [], None, color=(0,220,255), flags=cv2.DRAW_MATCHES_FLAGS_DRAW_RICH_KEYPOINTS); kp_frame[95:599,79:1101] = kp_view
cv2.putText(kp_frame, f"ORB keypoints on 3j_8 map ROI: {len(scene_kp or [])}", (18,30), cv2.FONT_HERSHEY_SIMPLEX, .62, (255,255,255), 2, cv2.LINE_AA)
cv2.imwrite(str(OUT / "3j8-orb-keypoints.png"), kp_frame)

def decode(path): return cv2.imdecode(np.frombuffer(path.read_bytes(), dtype=np.uint8), cv2.IMREAD_UNCHANGED)
def prepare(rgba):
    if rgba is None: return None, None
    if rgba.ndim == 3 and rgba.shape[2] == 4:
        alpha = rgba[:,:,3]; ys, xs = np.where(alpha > 8)
        if len(xs):
            rgba, alpha = rgba[ys.min():ys.max()+1, xs.min():xs.max()+1, :3], alpha[ys.min():ys.max()+1, xs.min():xs.max()+1]
        else: rgba, alpha = rgba[:,:,:3], None
    else: alpha = None
    return rgba, alpha

def _grid_cell(point, width, height, columns, rows):
    """Return a bounded GMS grid-cell id for an ORB keypoint."""
    column = min(columns - 1, max(0, int(point[0] * columns / max(1, width))))
    row = min(rows - 1, max(0, int(point[1] * rows / max(1, height))))
    return row * columns + column

def gms_filter(query_keypoints, train_keypoints, matches, query_size, train_size, columns=20, rows=20):
    """Fixed-scale Grid-based Motion Statistics match filter.

    This implements the core GMS cell-pair voting rule without the optional
    rotation/scale hypothesis sweep. It intentionally consumes the raw
    reciprocal BF matches: GMS decides whether their local cell motions agree,
    before Lowe ratio or RANSAC decides descriptor/geometric confidence.
    """
    if not matches:
        return [], {"sourceCells": columns * rows, "targetCells": columns * rows, "validCellPairs": 0}
    count = columns * rows
    votes = np.zeros((count, count), dtype=np.int32)
    source_cells = []
    target_cells = []
    for match in matches:
        source = _grid_cell(query_keypoints[match.queryIdx].pt, query_size[0], query_size[1], columns, rows)
        target = _grid_cell(train_keypoints[match.trainIdx].pt, train_size[0], train_size[1], columns, rows)
        source_cells.append(source); target_cells.append(target); votes[source, target] += 1
    best_target = np.argmax(votes, axis=1)
    best_votes = votes[np.arange(count), best_target]
    valid_pairs = set()
    for source in np.flatnonzero(best_votes):
        source_row, source_column = divmod(int(source), columns)
        target = int(best_target[source]); target_row, target_column = divmod(target, columns)
        support = 0; available = 0
        for row_offset in (-1, 0, 1):
            for column_offset in (-1, 0, 1):
                sr, sc = source_row + row_offset, source_column + column_offset
                tr, tc = target_row + row_offset, target_column + column_offset
                if not (0 <= sr < rows and 0 <= sc < columns and 0 <= tr < rows and 0 <= tc < columns):
                    continue
                available += 1
                neighbour_source = sr * columns + sc
                neighbour_target = tr * columns + tc
                if int(best_target[neighbour_source]) == neighbour_target:
                    support += int(votes[neighbour_source, neighbour_target])
        # The GMS paper's threshold is proportional to sqrt(mean support).
        # A reduced factor makes sparse icon templates observable while still
        # requiring at least a four-cell local motion consensus.
        threshold = max(4.0, 4.5 * np.sqrt(support / max(1, available)))
        if support >= threshold:
            valid_pairs.add((int(source), target))
    filtered = [match for match, source, target in zip(matches, source_cells, target_cells) if (source, target) in valid_pairs]
    return filtered, {"sourceCells": count, "targetCells": count, "validCellPairs": len(valid_pairs)}

def trial(template, mask, scale):
    h, w = template.shape[:2]; sw, sh = max(16, round(w*scale)), max(16, round(h*scale))
    view = cv2.resize(template, (sw,sh), interpolation=cv2.INTER_AREA); sm = cv2.resize(mask,(sw,sh),interpolation=cv2.INTER_AREA) if mask is not None else None
    kp, des = orb.detectAndCompute(cv2.cvtColor(view,cv2.COLOR_BGR2GRAY), sm); good=[]; gms=[]; inliers=[]; raw=[]; gms_stats={}
    if des is not None and scene_des is not None and len(kp or []) >= 4:
        # These reciprocal nearest-neighbour matches are deliberately retained
        # for diagnostics only. They show the feature detector is active, but
        # must not be interpreted as a semantic-node decision.
        raw = sorted(cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True).match(des, scene_des), key=lambda m: m.distance)
        gms, gms_stats = gms_filter(kp, scene_kp, raw, (view.shape[1], view.shape[0]), (map_roi.shape[1], map_roi.shape[0]))
        pairs = cv2.BFMatcher(cv2.NORM_HAMMING).knnMatch(des, scene_des, k=2); good=[a for a,b in pairs if a.distance < .78*b.distance]
        if len(good) >= 4:
            src=np.float32([kp[m.queryIdx].pt for m in good]).reshape(-1,1,2); dst=np.float32([scene_kp[m.trainIdx].pt for m in good]).reshape(-1,1,2); _, im=cv2.findHomography(src,dst,cv2.RANSAC,4.0)
            if im is not None: inliers=[m for m,f in zip(good,im.ravel().tolist()) if f]
    distances = [int(m.distance) for m in raw]
    return view, kp or [], raw, gms, good, inliers, scale, {
        "rawCrossCheck": len(raw),
        "rawDistanceMin": min(distances) if distances else None,
        "rawDistanceMedian": float(np.median(distances)) if distances else None, "gms": gms_stats,
    }

template_dir = ROOT / "assets" / "nodes" / "node_color"; pair_dir = OUT / "orb-node-color"; pair_dir.mkdir(parents=True, exist_ok=True); records=[]; keypoint_panels=[]
for path in sorted(template_dir.glob("*.png")):
    template, mask = prepare(decode(path))
    if template is None: continue
    trials=[trial(template,mask,s) for s in (.22,.28,.34,.42,.52,.66,.82,1.0)]
    view, tkp, raw, gms, good, inliers, matched_scale, match_stats=max(trials,key=lambda t:(len(t[5]),len(t[4]),len(t[3]),-abs(t[6]-.34)))
    if mask is not None:
        mask_view = cv2.resize(mask, (view.shape[1], view.shape[0]), interpolation=cv2.INTER_AREA)
        view = view.copy(); view[mask_view <= 8] = (30, 30, 30)
    score=len(inliers)/max(1,len(good)); panel_h=max(504,view.shape[0])+58; right_w=300; canvas=np.zeros((panel_h,1022+right_w,3),np.uint8); canvas[:]=(16,20,26); canvas[58:58+504,:1022]=map_roi
    display_scale=min((right_w-20)/max(1,view.shape[1]),(panel_h-78)/max(1,view.shape[0])); tw,th=max(1,round(view.shape[1]*display_scale)),max(1,round(view.shape[0]*display_scale)); thumb=cv2.resize(view,(tw,th),interpolation=cv2.INTER_AREA); ox,oy=1022+(right_w-tw)//2,58+(panel_h-58-th)//2; canvas[oy:oy+th,ox:ox+tw]=thumb
    # The separate keypoint image contains every map keypoint. Here the cap
    # preserves visibility of the image while reporting the exact rendered
    # count in the title.
    scene_draw = (scene_kp or [])[:800]
    template_draw = tkp[:800]
    for kp in scene_draw: cv2.circle(canvas,(round(kp.pt[0]),round(kp.pt[1]+58)),2,(0,220,255),-1)
    for kp in template_draw: cv2.circle(canvas,(round(ox+kp.pt[0]*display_scale),round(oy+kp.pt[1]*display_scale)),2,(0,80,255),-1)
    # Magenta: reciprocal BF nearest neighbours. This is intentionally a
    # generous layer: it exposes raw descriptor correspondences before the
    # ratio and RANSAC filters reduce them to defensible geometric evidence.
    for m in raw[:80]:
        a=(round(scene_kp[m.trainIdx].pt[0]),round(scene_kp[m.trainIdx].pt[1]+58)); b=(round(ox+tkp[m.queryIdx].pt[0]*display_scale),round(oy+tkp[m.queryIdx].pt[1]*display_scale)); cv2.line(canvas,a,b,(230,90,255),1,cv2.LINE_AA)
    # Blue: core GMS-consistent cell-pair votes, calculated from all reciprocal
    # BF matches. They are a separate filter, not added to RANSAC inliers.
    for m in gms[:100]:
        a=(round(scene_kp[m.trainIdx].pt[0]),round(scene_kp[m.trainIdx].pt[1]+58)); b=(round(ox+tkp[m.queryIdx].pt[0]*display_scale),round(oy+tkp[m.queryIdx].pt[1]*display_scale)); cv2.line(canvas,a,b,(255,150,40),2,cv2.LINE_AA)
    inlier_ids={id(m) for m in inliers}
    for m in good[:100]:
        a=(round(scene_kp[m.trainIdx].pt[0]),round(scene_kp[m.trainIdx].pt[1]+58)); b=(round(ox+tkp[m.queryIdx].pt[0]*display_scale),round(oy+tkp[m.queryIdx].pt[1]*display_scale)); cv2.line(canvas,a,b,(0,215,255) if id(m) not in inlier_ids else (70,235,90),2 if id(m) in inlier_ids else 1,cv2.LINE_AA)
    cv2.putText(canvas,f"3j_8 <-> {path.name} | scene kp={len(scene_kp or [])} (draw {len(scene_draw)}) template kp={len(tkp)} (draw {len(template_draw)})",(12,28),cv2.FONT_HERSHEY_SIMPLEX,.50,(255,255,255),1,cv2.LINE_AA)
    cv2.putText(canvas,f"cross-check={len(raw)} GMS={len(gms)} good={len(good)} inliers={len(inliers)} score={score:.2f} scale={matched_scale:.2f} median-H={match_stats['rawDistanceMedian']}",(12,48),cv2.FONT_HERSHEY_SIMPLEX,.40,(190,230,255),1,cv2.LINE_AA)
    cv2.putText(canvas,"cyan/red keypoints | magenta raw BF | blue GMS cell-consistent | yellow Lowe | green RANSAC",(12,66),cv2.FONT_HERSHEY_SIMPLEX,.40,(190,230,255),1,cv2.LINE_AA)
    output_name=path.stem.replace("$","_")+"-orb-pair.png"; cv2.imwrite(str(pair_dir/output_name),canvas)
    scale_stats=[{"scale":float(t[6]),"keypoints":len(t[1]),"rawCrossCheckMatches":len(t[2]),"gmsMatches":len(t[3]),"gms":t[7]["gms"],"goodMatches":len(t[4]),"inliers":len(t[5])} for t in trials]
    records.append({"template":path.name,"output":str(pair_dir/output_name),"templateKeypoints":len(tkp),"rawCrossCheckMatches":len(raw),"gmsMatches":len(gms),"gms":match_stats["gms"],"rawDistanceMin":match_stats["rawDistanceMin"],"rawDistanceMedian":match_stats["rawDistanceMedian"],"goodMatches":len(good),"inliers":len(inliers),"score":round(float(score),4),"matchedScale":matched_scale,"scaleStats":scale_stats})
    # Keep a dedicated, uncropped template-keypoint view. This is separate from
    # the pair view so its thumbnail never hides points due to match-line clutter.
    kp_panel = np.zeros((210, 210, 3), np.uint8); kp_panel[:] = (24, 28, 34)
    kp_scale = min(190 / max(1, view.shape[1]), 170 / max(1, view.shape[0]))
    kw, kh = max(1, round(view.shape[1] * kp_scale)), max(1, round(view.shape[0] * kp_scale))
    thumb = cv2.resize(view, (kw, kh), interpolation=cv2.INTER_AREA)
    kx, ky = (210 - kw) // 2, 12 + max(0, (170 - kh) // 2)
    kp_panel[ky:ky + kh, kx:kx + kw] = thumb
    for keypoint in tkp:
        px = round(kx + keypoint.pt[0] * kp_scale); py = round(ky + keypoint.pt[1] * kp_scale)
        if 0 <= px < 210 and 0 <= py < 190:
            cv2.circle(kp_panel, (px, py), 2, (0, 80, 255), -1)
    cv2.putText(kp_panel, path.name[:26], (5, 194), cv2.FONT_HERSHEY_SIMPLEX, .34, (255,255,255), 1, cv2.LINE_AA)
    cv2.putText(kp_panel, f"kp={len(tkp)} scale={matched_scale:.2f}", (5, 207), cv2.FONT_HERSHEY_SIMPLEX, .34, (190,220,255), 1, cv2.LINE_AA)
    keypoint_panels.append(kp_panel)

thumb_w,thumb_h,cols=300,178,4; rows=max(1,int(np.ceil(len(records)/cols))); sheet=np.zeros((rows*thumb_h,cols*thumb_w,3),np.uint8); sheet[:]=(24,28,34)
for i,r in enumerate(records):
    rr,cc=divmod(i,cols); x0,y0=cc*thumb_w,rr*thumb_h; rgba=decode(template_dir/r["template"]); rgb=rgba[:,:,:3] if rgba is not None and rgba.ndim==3 else rgba
    if rgb is not None: sheet[y0+8:y0+118,x0+8:x0+118]=cv2.resize(rgb,(110,110),interpolation=cv2.INTER_AREA)
    cv2.putText(sheet,r["template"][:31],(x0+126,y0+30),cv2.FONT_HERSHEY_SIMPLEX,.42,(255,255,255),1,cv2.LINE_AA); cv2.putText(sheet,f"kp {r['templateKeypoints']} raw {r['rawCrossCheckMatches']} GMS {r['gmsMatches']} Lowe {r['goodMatches']}",(x0+126,y0+60),cv2.FONT_HERSHEY_SIMPLEX,.31,(190,220,255),1,cv2.LINE_AA); cv2.putText(sheet,f"inliers {r['inliers']} score {r['score']:.2f} s={r['matchedScale']:.2f}",(x0+126,y0+88),cv2.FONT_HERSHEY_SIMPLEX,.42,(120,255,150),1,cv2.LINE_AA)
cv2.imwrite(str(OUT/"3j8-orb-node-graph.png"),sheet); (OUT/"3j8-orb-node-color-results.json").write_text(json.dumps({"algorithm":"ORB + reciprocal BFMatcher(Hamming) + core fixed-scale GMS + Lowe ratio 0.78 + RANSAC findHomography","gms":"20x20 fixed-scale grid motion statistics; no rotation/scale hypotheses","sceneKeypoints":len(scene_kp or []),"templates":records},ensure_ascii=False,indent=2),encoding="utf-8")
kp_cols, kp_w, kp_h = 4, 210, 210
kp_rows = max(1, int(np.ceil(len(keypoint_panels) / kp_cols)))
kp_sheet = np.zeros((kp_rows * kp_h, kp_cols * kp_w, 3), np.uint8); kp_sheet[:] = (16, 20, 26)
for i, panel in enumerate(keypoint_panels):
    rr, cc = divmod(i, kp_cols); kp_sheet[rr * kp_h:(rr + 1) * kp_h, cc * kp_w:(cc + 1) * kp_w] = panel
cv2.imwrite(str(OUT / "3j8-orb-node-color-keypoints.png"), kp_sheet)
print(json.dumps({"orbGraph":str(OUT/"3j8-orb-node-graph.png"),"orbKeypoints":str(OUT/"3j8-orb-keypoints.png"),"orbPairs":str(pair_dir),"orbSummary":str(OUT/"3j8-orb-node-color-results.json")},ensure_ascii=False,indent=2))
