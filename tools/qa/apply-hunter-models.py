"""Install verified renders and calibrate model units to the existing on-map idle size."""
import json
from pathlib import Path
from shutil import copyfile
from collections import defaultdict
import argparse
import re

ROOT=Path(__file__).resolve().parents[2]
OUT=ROOT/"outputs/hunter-clip-audit"


def records(value):
    if not isinstance(value,dict):return
    if value.get("mime")=="video/webm" and value.get("path"):
        yield value
    else:
        for child in value.values():yield from records(child)


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--apply",action="store_true")
    args=parser.parse_args()
    manifest_path=ROOT/"config/assets.json"
    manifest=json.loads(manifest_path.read_text(encoding="utf8"))
    original=json.loads((OUT/"clips.json").read_text())
    grouped=defaultdict(list)
    for r in records(manifest["enemies"]):grouped[r["path"]].append(r)
    result={}
    installs={}
    before_bytes=sum((ROOT/"assets"/p).stat().st_size for p in grouped if (ROOT/"assets"/p).is_file())
    models=json.loads((OUT/"upstream/models.json").read_text())
    if args.apply:
        ready={p.parent.name+"/"+p.stem for p in (OUT/"renders").glob("*/*.json") if p.name!="inventory.json" and json.loads(p.read_text()).get("outline")=="coverage-v1"}
        if any((row["model"]+"/"+re.sub(r"[^a-z0-9_-]","_",row["action"].lower())) not in ready for row in json.loads((OUT/"calibration.json").read_text()).values()):
            raise ValueError("Finish the calibrated rendering pass first")
    for id in models:
        folder=OUT/"renders"/id
        index=folder/"inventory.json"
        if not index.exists():continue
        inventory=json.loads(index.read_text())["inventory"]
        items={}
        for path,name in inventory.items():
            if not name:continue
            stem=re.sub(r"[^a-z0-9_-]","_",name.lower())
            meta=folder/(stem+".json")
            if meta.is_file():
                row=json.loads(meta.read_text())
                if row["edgeFrames"]:raise ValueError(f"Model touched crop in {path}")
                items[path]=(folder/(stem+".webm"),row)
        # Multi-part entities have their own idle and physical size. Preserve authored
        # invisibility and exceptional alignment of the independent S pursuit.
        if not items or id=="s":continue
        ref=next((p for p in items if re.search(r"/(a_idle|idle|move_2|b_idle|c1_idle|skill_idle_a)_outlined",p) and items[p][1]["body"]>2 and original["metrics"].get(p,{}).get("body",0)>2),None)
        if not ref:ref=next((p for p,(_,d) in items.items() if d["body"]>2 and original["metrics"].get(p,{}).get("body",0)>2),None)
        if not ref:continue
        refdata=items[ref][1]
        base=.74 if id=="c8" else .84
        refscale=base*original["metrics"][ref]["body"]*384/(112*refdata["body"])
        unit=refscale/refdata["camera"]["span"]
        refcam=refdata["camera"]
        wx=refcam["x"]+(refdata["footX"]/384-.5)*refcam["span"]
        wy=refcam["y"]+(.5-refdata["footY"]/384)*refcam["span"]
        for p,(file,row) in items.items():
            cam=row["camera"]
            anchor={"x":round(384*(.5+(wx-cam["x"])/cam["span"]),3),"y":round(384*(.5+(cam["y"]-wy)/cam["span"]),3),"width":384,"height":384}
            scale=round(unit*cam["span"],6)
            result[p]=dict(model=id,action=inventory[p],scale=scale,anchor=anchor,camera=cam["span"],unit=unit,frames=row["frames"],bytes=file.stat().st_size,reference=ref)
            if args.apply:
                target=ROOT/"assets"/p
                installs[target]=file
                for r in grouped[p]:
                    r["modelViewport"]=[round(cam[k],5) for k in ("x","y","span")]
                    r["spriteScale"]=scale
                    r["groundAnchor"]=anchor
    captures={}
    for p in grouped.keys()-result.keys():
        file=(OUT/"captures"/p)
        if not file.with_suffix(".json").exists():continue
        row=json.loads(file.with_suffix(".json").read_text())
        if row["edgeFrames"]:raise ValueError("Capture touches edge: "+p)
        captures[p]=dict(scale=row["spriteScale"],frames=row["frames"],bytes=file.stat().st_size)
        if args.apply:
            target=ROOT/"assets"/p
            installs[target]=file
            for r in grouped[p]:r["spriteScale"]=row["spriteScale"]
    (OUT/"capture-calibration.json").write_text(json.dumps(captures,indent=2),encoding="utf8")
    if args.apply:
        if len(installs) != len(grouped):
            raise ValueError("Missing renders or retained captures; run both passes before installing.")
        for target, source in installs.items():
            stage=target.with_suffix(".installing.webm")
            copyfile(source,stage)
            stage.replace(target)
        manifest["assetRevision"]="20261125-hunter-model-space"
        manifest_path.write_bytes((json.dumps(manifest,ensure_ascii=False,indent=2)+"\n").encode())
    (OUT/"calibration.json").write_text(json.dumps(result,indent=2),encoding="utf8")
    print(len(result),"regenerated;",len(grouped)-len(result),"retained;",before_bytes,"original bytes;",sum(v["bytes"] for v in result.values()),"rendered bytes")
    print("Scale range",min(v["scale"] for v in result.values()),max(v["scale"] for v in result.values()))
    print("Projected origins outside clip",sum(not(0<=v["anchor"]["x"]<=384 and 0<=v["anchor"]["y"]<=384) for v in result.values()))

if __name__=="__main__":
    main()
