"""Normalize Intrusive Call exports onto a shared transparent center anchor.

The source Grab clips bake large root translations into their 1000px canvas.
Keep their visible silhouette centered so contact in map coordinates also means
visual contact. Work one frame at a time; retain the original RGBA pixels.
"""
import argparse
from pathlib import Path
import subprocess

import numpy as np
from PIL import Image


def silhouette_center(frame):
    rgba = np.asarray(frame.convert("RGBA"))
    weights = np.where(rgba[:, :, 3] >= 96, rgba[:, :, 3], 0).astype(float)
    total = weights.sum()
    if total:
        cx = int(round((weights.sum(axis=0) * np.arange(rgba.shape[1])).sum() / total))
        cy = int(round((weights.sum(axis=1) * np.arange(rgba.shape[0])).sum() / total))
    else:
        cx, cy = rgba.shape[1] // 2, rgba.shape[0] // 2
    return cx, cy


def normalize(frame, center, size=640):
    cx, cy = center
    # PIL crop pads with transparent pixels at the source image edges.
    return frame.crop((cx - size // 2, cy - size // 2, cx + size // 2, cy + size // 2))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    ffmpeg = Path(__file__).resolve().parents[1] / "node_modules/ffmpeg-static/ffmpeg.exe"
    args.output.mkdir(parents=True, exist_ok=True)
    for source in sorted(args.source.glob("侵入式调用-默认-战斗-*.webm")):
        action = source.stem.split("-战斗-")[1].removesuffix("-x1").lower()
        # Estimate one anchor from the whole clip. Per-frame recentering would
        # erase the model's motion and make limbs wobble against the map.
        probe = subprocess.run([str(ffmpeg), "-v", "error", "-c:v", "libvpx-vp9", "-i", str(source),
                                "-vf", "fps=3,scale=250:250", "-f", "rawvideo", "-pix_fmt", "rgba", "-"],
                               check=True, capture_output=True).stdout
        probe_frames = np.frombuffer(probe, np.uint8).reshape(-1, 250, 250, 4)
        centers = [silhouette_center(Image.fromarray(frame, "RGBA")) for frame in probe_frames]
        center = tuple(int(round(sum(point[axis] for point in centers) / max(1, len(centers)) * 4)) for axis in range(2))
        decode = subprocess.Popen([str(ffmpeg), "-v", "error", "-c:v", "libvpx-vp9", "-i", str(source),
                                   "-vf", "fps=30", "-f", "rawvideo", "-pix_fmt", "rgba", "-"], stdout=subprocess.PIPE)
        encode = subprocess.Popen([str(ffmpeg), "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba",
                                   "-s", "640x640", "-r", "30", "-i", "-", "-an", "-c:v", "libvpx-vp9",
                                   "-lossless", "1", "-pix_fmt", "yuva420p", "-auto-alt-ref", "0", "-row-mt", "1",
                                   str(args.output / f"{action}.webm")], stdin=subprocess.PIPE)
        count = 0
        try:
            while True:
                data = decode.stdout.read(1000 * 1000 * 4)
                if not data:
                    break
                if len(data) != 1000 * 1000 * 4:
                    raise RuntimeError("Incomplete decoded frame")
                frame = normalize(Image.frombytes("RGBA", (1000, 1000), data), center)
                encode.stdin.write(frame.tobytes())
                count += 1
        finally:
            decode.stdout.close()
            encode.stdin.close()
        if decode.wait() or encode.wait():
            raise RuntimeError(f"Failed to normalize {source}")
        print(f"{action}: {count} frames", flush=True)
    still = args.source / "侵入式调用-默认-战斗-Grab_Loop-f0.png"
    normalize(Image.open(still).convert("RGBA"), silhouette_center(Image.open(still))).save(args.output / "grab_loop.png")


if __name__ == "__main__":
    main()
