"""Re-outline custom captures and setup poses using their supplied RGBA exports."""
import json
from pathlib import Path
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

ROOT=Path(__file__).resolve().parents[2]
OUT=ROOT/"outputs/hunter-clip-audit"


def main():
    manifest=json.loads((ROOT/"config/assets.json").read_text(encoding="utf8"))
    plan=json.loads((OUT/"calibration.json").read_text())
    matches=json.loads((OUT/"scales.json").read_text())
    def walk(item):
        if not isinstance(item,dict):return
        if item.get("mime")=="video/webm" and item.get("path"):yield item
        else:
            for child in item.values():yield from walk(child)
    clips={v["path"]:v for v in walk(manifest["enemies"]) if v["path"] not in plan}
    def convert(item):
        p,clip=item
        source=ROOT.parent/"敌人动作"/clip["sourceAsset"] if clip.get("sourceAsset") else ROOT/"assets"/re.sub(r"_outlined.*\.webm$",".webm",p)
        if not source.exists():raise FileNotFoundError(source)
        probe=subprocess.run([str(ROOT/"node_modules/ffmpeg-static/ffmpeg.exe"),"-hide_banner","-i",str(source)],capture_output=True)
        decoder="libvpx-vp9" if b"Video: vp9" in probe.stderr else "libvpx"
        dest=(OUT/"captures"/p).with_suffix("")
        dest.parent.mkdir(parents=True,exist_ok=True)
        data=dict(source=str(source),decoder=decoder,fps=30,spriteScale=round(.84*(matches[p]["scale"] or 1),6))
        subprocess.run([sys.executable,str(ROOT/"tools/qa/encode-hunter-frames.py"),str(dest),json.dumps(data)],check=True)
    with ThreadPoolExecutor(3) as pool:list(pool.map(convert,clips.items()))
    print(len(clips),"capture clips",flush=True)


if __name__=="__main__":
    main()
