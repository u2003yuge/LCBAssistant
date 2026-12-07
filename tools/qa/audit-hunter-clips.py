"""Decode every configured hunter WebM, including secondary units and aliases."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import argparse
import json
import subprocess

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "outputs/hunter-clip-audit"
SIZE = 112
FFMPEG = ROOT / "node_modules/ffmpeg-static/ffmpeg.exe"


def records(obj):
    for key, value in obj.items():
        if isinstance(value, dict):
            if value.get("mime") == "video/webm":
                yield key, value["path"]
            else:
                for sub, path in records(value):
                    yield f"{key}.{sub}", path


def measure(relative):
    file = ROOT / "assets" / relative
    cmd = [str(FFMPEG), "-v", "error", "-threads", "1", "-c:v", "libvpx-vp9", "-i", str(file),
           "-vf", f"scale={SIZE}:{SIZE}:force_original_aspect_ratio=decrease,pad={SIZE}:{SIZE}:(ow-iw)/2:oh-ih:color=black@0",
           "-vsync", "0", "-threads", "1", "-pix_fmt", "rgba", "-f", "rawvideo", "-"]
    raw = subprocess.run(cmd, capture_output=True, check=True).stdout
    frames = np.frombuffer(raw, np.uint8).reshape(-1, SIZE, SIZE, 4)
    if not len(frames):
        raise ValueError(f"Zero frames: {relative}")
    alpha = frames[:, :, :, 3]
    white = ((frames[:, :, :, :3].min(3) >= 230) & (alpha >= 225)).mean((1, 2))
    body = (frames[:, :, :, :3].min(3) < 209) & (alpha >= 180)
    sizes = []
    borders = []
    for mask in body:
        count, _, stats, _ = cv2.connectedComponentsWithStats(mask.astype("uint8"))
        if count > 1:
            x, y, w, h, area = stats[1 + np.argmax(stats[1:, 4])]
            if area >= 12:
                sizes.append(float(area) ** .5)
                borders.append(bool(x == 0 or y == 0 or x+w == SIZE or y+h == SIZE))
    middle = frames[len(frames)//2].copy()
    out = OUT / relative
    out.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(out.with_suffix(".png")), cv2.cvtColor(middle, cv2.COLOR_RGBA2BGRA))
    return relative, dict(frames=len(frames), body=round(float(np.median(sizes)), 2) if sizes else 0,
                          edge=sum(borders), white=round(float(white.max()), 4),
                          noBody=int((body.sum((1,2)) == 0).sum()))


def main():
    global OUT
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, default=OUT / "final")
    OUT = parser.parse_args().output
    manifest = json.loads((ROOT / "config/assets.json").read_text("utf-8"))
    slots = {hunter: dict(records(item)) for hunter, item in manifest["enemies"].items()}
    paths = sorted({path for entries in slots.values() for path in entries.values()})
    OUT.mkdir(exist_ok=True, parents=True)
    with ThreadPoolExecutor(max_workers=4) as pool:
        metrics = dict(pool.map(measure, paths))
    (OUT / "clips.json").write_text(json.dumps(dict(slots=slots, metrics=metrics), indent=2), encoding="utf-8")
    print(f"{len(slots)} hunters, {len(paths)} unique clips, {sum(v['frames'] for v in metrics.values())} frames")


if __name__ == "__main__":
    main()
