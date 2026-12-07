"""Archive superseded built-in outline variants, preserving their original relative paths."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import zipfile
import uuid

ROOT = Path(__file__).resolve().parents[2]
ASSETS = ROOT / "assets"
GENERATED = re.compile(r"_outlined(?:_(?:\d+[a-z]?|crisp|smooth|stable))?\.webm$", re.I)

def asset_paths(data):
    if isinstance(data, dict):
        if data.get("path"):
            yield data["path"]
        for value in data.values():
            yield from asset_paths(value)
    elif isinstance(data, list):
        for value in data:
            yield from asset_paths(value)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    active = set(asset_paths(json.loads((ROOT/"config/assets.json").read_text(encoding="utf8"))))
    files = {}
    for group in ("operators", "enemies"):
        folder = ASSETS / group
        for file in folder.rglob("*.webm"):
            rel = file.relative_to(ASSETS).as_posix()
            if rel in active or not GENERATED.search(file.name):
                continue
            if file.resolve(strict=True) != file or not file.is_relative_to(folder):
                raise ValueError(f"Unexpected file location: {file}")
            files[rel] = file
    print(f"{len(files)} superseded variants, {sum(p.stat().st_size for p in files.values()):,} bytes", flush=True)
    if not args.apply or not files:
        return
    output = ROOT / "outputs" / "archived-assets"
    output.mkdir(parents=True, exist_ok=True)
    archive = output / ("superseded-outlines-" + uuid.uuid4().hex[:8] + ".zip")
    hashes = {}
    with zipfile.ZipFile(archive, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=1) as packed:
        for rel, file in files.items():
            data = file.read_bytes()
            hashes[rel] = hashlib.sha256(data).hexdigest()
            packed.writestr("assets/"+rel, data)
        packed.writestr("SHA256.json", json.dumps(hashes, ensure_ascii=False, indent=2))
    with zipfile.ZipFile(archive) as packed:
        for rel, digest in hashes.items():
            if hashlib.sha256(packed.read("assets/"+rel)).hexdigest() != digest:
                raise ValueError(f"Archive verification failed: {rel}")
    # Recheck each input before unlinking so a concurrently edited file stays in place.
    for rel, file in files.items():
        if file.resolve(strict=True) != file or hashlib.sha256(file.read_bytes()).hexdigest() != hashes[rel]:
            raise ValueError(f"Source changed during archival: {file}")
        file.unlink()
    print(f"Verified archive: {archive} ({archive.stat().st_size:,} bytes)")

if __name__ == "__main__":
    main()
