"""Cache the public Spine sources for hunters with clipped exports (QA workspace only)."""
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import json
import re
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / "outputs/hunter-clip-audit/upstream"
NAMES = {"C-1":"jet","B-8":"knight","B-1":"charger","B-2":"dice"}
RUNTIME = "https://raw.githubusercontent.com/EsotericSoftware/spine-runtimes/3.8/spine-ts/build/spine-webgl.js"


def download(url):
    for attempt in range(3):
        try:
            with urllib.request.urlopen(url, timeout=25) as response:
                return response.read()
        except OSError:
            if attempt == 2:
                raise


def cache_file(path,url):
    if not path.exists():
        path.write_bytes(download(url))


def fetch(item):
    actor, name = item
    folder = CACHE/actor
    folder.mkdir(exist_ok=True)
    page = "https://prts.wiki/w/"+urllib.parse.quote(name)
    html = download(page).decode()
    config = json.loads(re.search(r'id="SPINEDATA"[^>]*>(.*?)</span>',html,re.S)[1])
    costumes = next(iter(config["skin"].values()))
    model = next(iter(costumes.values()))
    base = config["prefix"] + model["file"]
    tag=folder/"origin.txt"
    if not tag.exists() and (folder/"model.skel").exists():
        # Legacy caches have no source label. Validate the binary during migration.
        (folder/"model.skel").write_bytes(download(base+".skel"))
        (folder/"model.atlas").write_bytes(download(base+".atlas"))
    if tag.exists() and tag.read_text()!=base:
        for file in (folder/"model.skel",folder/"model.atlas"):file.unlink(missing_ok=True)
    cache_file(folder/"model.skel",base+".skel")
    tag.write_text(base)
    cache_file(folder/"model.atlas",base+".atlas")
    atlas = (folder/"model.atlas").read_text(encoding="utf8")
    for image in re.findall(r"^([^\s:]+\.png)\s*$",atlas,re.M):
        cache_file(folder/image,config["prefix"]+urllib.parse.quote(image))
    print(actor,model["file"],flush=True)
    return actor,dict(page=page,skin=model.get("skin"),base=base)


def main():
    CACHE.mkdir(parents=True,exist_ok=True)
    cache_file(CACHE/"spine-webgl.js",RUNTIME)
    clips=json.loads((CACHE.parent/"clips.json").read_text())
    manifest=json.loads((ROOT/"config/assets.json").read_text(encoding="utf8"))["enemies"]
    names_by_id={}
    for line in (ROOT/"名称.md").read_text(encoding="utf8").splitlines():
        code=re.search(r"[ABC]-\d+",line)
        if not code:continue
        key=NAMES.get(code[0],code[0].replace("-","").lower())
        names=re.findall(r"\[([^\]]+)\]\(",line)
        names_by_id[key]=names[0]
        if key in ("a2","c3"):names_by_id[key+"-second"]=names[1]
        if key=="b10":names_by_id.update({"b10-guan":names[1],"b10-zhang":names[2]})
    paths={}
    def walk(obj):
        if not isinstance(obj,dict):return
        if "path" in obj and obj.get("mime")=="video/webm":yield obj
        else:
            for item in obj.values():yield from walk(item)
    for hunter,entity in manifest.items():
        for record in walk(entity):
            p=record["path"]
            parts=p.split("/")
            unit=parts[-2] if len(parts)>3 else hunter
            if unit in ("guan","zhang"):unit="b10-"+unit
            if unit=="partner":unit=hunter+"-second"
            name=Path(record.get("sourceAsset","")).name.split("-默认-")[0]
            if name:
                names_by_id[unit]=name
            # Compatibility skill slots were exported from the other knight.
            if hunter=="c3" and "/skill_" in p and "343" not in p:
                unit="c3" if "/partner/" in p else "c3-second"
            paths[p]=unit
    (CACHE/"path-models.json").write_text(json.dumps(paths,indent=2))
    items=list(names_by_id.items())
    with ThreadPoolExecutor(5) as pool:
        catalog={}
        for item,task in [(item,pool.submit(fetch,item)) for item in items]:
            try:
                key,model=task.result()
                catalog[key]=model
            except Exception as error:
                print("Unavailable",item,error,flush=True)
    (CACHE/"models.json").write_text(json.dumps(catalog,ensure_ascii=False,indent=2),encoding="utf8")


if __name__=="__main__":
    main()
