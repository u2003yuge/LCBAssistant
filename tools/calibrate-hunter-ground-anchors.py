"""Measure persistent sprite foot anchors; never scan animation pixels at runtime.

Decode the alpha channel with libvpx (the native VP9 decoder discards alpha).
Use a canonical, bottom-aligned 320px square matching CSS object-fit:contain.
Keep one anchor per clip for the entire animation to preserve natural motion.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import json
import subprocess
from pathlib import Path

import numpy as np
import cv2
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
SIZE = 320
REPORT_DIR = ROOT / "outputs" / "hunter-ground-audit"
ALGORITHM = "foot-anchor-v2-supported-body-alpha225-48frames-8fps"


def video_records(value, prefix=""):
    if not isinstance(value, dict):
        return
    if value.get("mime") == "video/webm" and value.get("path"):
        yield prefix, value
        return
    for key, item in value.items():
        if key != "groundAnchor":
            yield from video_records(item, f"{prefix}.{key}" if prefix else key)


def measure(path):
    source = ROOT / "assets" / path
    stat = source.stat()
    signature = f"{ALGORITHM}:{path}:{stat.st_size}:{stat.st_mtime_ns}"
    key = hashlib.sha256(signature.encode()).hexdigest()[:20]
    cache = REPORT_DIR / "measurements" / f"{key}.json"
    thumbnail = REPORT_DIR / "measurements" / f"{key}.png"
    if cache.exists() and thumbnail.exists():
        return path, json.loads(cache.read_text(encoding="utf-8"))
    ffmpeg = ROOT / "node_modules" / "ffmpeg-static" / "ffmpeg.exe"
    decoded = subprocess.run([
        str(ffmpeg), "-hide_banner", "-loglevel", "error", "-c:v", "libvpx-vp9",
        "-i", str(source), "-vf",
        f"fps=8,scale={SIZE}:{SIZE}:force_original_aspect_ratio=decrease,pad={SIZE}:{SIZE}:(ow-iw)/2:oh-ih:color=black@0",
        "-frames:v", "48", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1",
    ], capture_output=True, check=True, timeout=90, creationflags=subprocess.CREATE_NO_WINDOW)
    frames = np.frombuffer(decoded.stdout, dtype=np.uint8).reshape(-1, SIZE, SIZE, 4)
    if not len(frames):
        # A one-frame transition can be shorter than the sampling interval.
        command = [str(ffmpeg), "-hide_banner", "-loglevel", "error", "-c:v", "libvpx-vp9", "-i", str(source), "-vf",
                   f"scale={SIZE}:{SIZE}:force_original_aspect_ratio=decrease,pad={SIZE}:{SIZE}:(ow-iw)/2:oh-ih:color=black@0",
                   "-frames:v", "1", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"]
        decoded = subprocess.run(command, capture_output=True, check=True, timeout=90, creationflags=subprocess.CREATE_NO_WINDOW)
        frames = np.frombuffer(decoded.stdout, dtype=np.uint8).reshape(-1, SIZE, SIZE, 4)
    feet = []
    areas = []
    for frame in frames:
        count, labels, stats, _ = cv2.connectedComponentsWithStats((frame[:, :, 3] >= 225).astype(np.uint8), connectivity=8)
        if count <= 1:
            continue
        sizes = stats[:, cv2.CC_STAT_AREA].copy(); sizes[0] = 0
        component = labels == sizes.argmax()
        if sizes.max() < 16:
            continue
        ys, xs = np.where(component)
        bottom = int(ys.max())
        # A spear, sword, muzzle or trailing ribbon is not a supporting foot.
        # Find the broad lower body inside its mass distribution first, then
        # keep its small rounded edge. This also avoids alternating between
        # a weapon tip and a foot as an idle pose changes.
        low_x, center_x, high_x = np.quantile(xs, [.1, .5, .9])
        core = component.copy()
        core[:, :int(low_x)] = False
        core[:, int(high_x) + 1:] = False
        row_counts = core.sum(axis=1)
        lower_rows = row_counts.copy(); lower_rows[:int(np.median(ys))] = 0
        supported = np.flatnonzero(lower_rows >= max(2, float(lower_rows.max()) * .3))
        core_bottom = int(np.where(core)[0].max())
        dense_bottom = int(supported[-1]) if len(supported) else core_bottom
        has_spur = bottom - dense_bottom > 5
        body_bottom = min(core_bottom, dense_bottom + 2) if has_spur else bottom
        foot_xs = xs[(ys >= body_bottom - 5) & (ys <= body_bottom)]
        foot_x = (int(foot_xs.min()) + int(foot_xs.max()) + 1) / 2
        if has_spur or abs(foot_x - center_x) > float(xs.max() - xs.min()) * .1:
            core_ys, core_xs = np.where(core)
            band = core_xs[(core_ys >= body_bottom - 5) & (core_ys <= body_bottom)]
            if len(band):
                foot_x = (int(band.min()) + int(band.max()) + 1) / 2
        feet.append((foot_x, body_bottom + 1))
        areas.append(int(sizes.max()))
    if not len(frames):
        raise ValueError(f"No frames decoded: {path}")
    empty = not feet
    anchor = np.median(feet, axis=0) if feet else np.array([SIZE / 2, SIZE])
    result = {
        "path": path, "algorithm": ALGORITHM,
        "anchor": {"x": float(anchor[0]), "y": float(anchor[1]), "width": SIZE, "height": SIZE},
        "frames": len(feet),
        "empty": empty,
        "motionSpan": {"x": float(np.ptp(np.array(feet)[:, 0])) if feet else 0, "y": float(np.ptp(np.array(feet)[:, 1])) if feet else 0},
        "thumbnail": f"measurements/{key}.png",
    }
    image = Image.fromarray(frames[0]).copy()
    draw = ImageDraw.Draw(image)
    x, y = anchor
    draw.line([(x - 12, y), (x + 12, y)], fill="#54ead5", width=2)
    draw.line([(x, y - 8), (x, y + 8)], fill="#54ead5", width=2)
    image.save(thumbnail)
    cache.write_bytes((json.dumps(result, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    return path, result


def main():
    args = argparse.ArgumentParser()
    args.add_argument("--apply", action="store_true")
    args.add_argument("--idle-only", action="store_true")
    options = args.parse_args()
    manifest_path = ROOT / "config" / "assets.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    records = [(enemy_id, slot, asset) for enemy_id, definition in manifest["enemies"].items()
               for slot, asset in video_records(definition)
               if not options.idle_only or "idle" in slot or "default" in slot or "move_2" in slot]
    paths = sorted({asset["path"] for _, _, asset in records})
    (REPORT_DIR / "measurements").mkdir(parents=True, exist_ok=True)
    measured = {}
    failures = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as executor:
        futures = {executor.submit(measure, path): path for path in paths}
        for future in concurrent.futures.as_completed(futures):
            path = futures[future]
            try:
                _, result = future.result(); measured[path] = result
            except Exception as error:
                failures.append({"path": path, "error": str(error)})
            if (len(measured) + len(failures)) % 30 == 0:
                print(f"Measured {len(measured)}/{len(paths)}, failed {len(failures)}", flush=True)
    rows = []
    for enemy_id, slot, asset in records:
        result = measured.get(asset["path"])
        if not result:
            continue
        if asset.get("groundAnchorReference"):
            # Death/collapse clips share the standing model's canvas origin;
            # their falling fragments must not redefine its ground plane.
            parent = manifest["enemies"][enemy_id]
            for name in slot.split(".")[:-1]:
                parent = parent[name]
            reference = parent.get(asset["groundAnchorReference"], {}).get("groundAnchor")
            if reference:
                result = {**result, "measuredAnchor": result["anchor"], "anchor": dict(reference)}
        old = asset.get("groundAnchor") or manifest["enemies"][enemy_id].get("groundAnchor")
        anchor = result["anchor"]
        scale = .84 if asset.get("outlineProcessed") else 1
        old_y = 36 - (SIZE - anchor["y"]) * 160 / SIZE * scale
        if old:
            old_y += (old["height"] - old["y"]) * 160 / max(old["width"], old["height"]) * scale - 36
        rows.append({"hunter": enemy_id, "slot": slot, "oldVerticalError": round(old_y, 2), **result})
        if options.apply:
            asset["groundAnchor"] = anchor
    report = {"algorithm": ALGORITHM, "uniqueClips": len(paths), "hunters": len({r[0] for r in records}), "records": rows, "failures": failures}
    (REPORT_DIR / "asset-audit.json").write_bytes((json.dumps(report, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    if options.apply and not failures:
        manifest["assetRevision"] = "20261121-hunter-ground-anchors"
        manifest_path.write_bytes((json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    print(json.dumps({"hunters": report["hunters"], "uniqueClips": len(paths), "records": len(rows), "failures": failures, "applied": options.apply and not failures}), flush=True)
    if failures:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
