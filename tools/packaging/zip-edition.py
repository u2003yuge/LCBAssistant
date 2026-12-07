"""Archive an extracted Windows release, verify every entry, then replace the previous ZIP."""
import argparse
import os
from pathlib import Path
import tempfile
import zipfile

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    folder = args.folder.resolve(strict=True)
    output = args.output.resolve()
    has_launcher = (folder / "LCB Assistant.exe").is_file() or any(folder.glob("LCB Assistant *.exe"))
    if not (folder / "resources/app.asar").is_file() or not has_launcher:
        raise ValueError("Not an extracted Windows edition")
    if output.suffix.lower() != ".zip" or folder in output.parents:
        raise ValueError("Choose a ZIP destination outside the release")
    files = sorted(p for p in folder.rglob("*") if p.is_file())
    if any(p.name.startswith("app.before-") for p in files):
        raise ValueError("Move archive backups out of the distributable directory")
    with tempfile.NamedTemporaryFile(dir=output.parent, prefix=output.stem+"-", suffix=".tmp", delete=False) as handle:
        candidate = Path(handle.name)
    try:
        with zipfile.ZipFile(candidate, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=7) as archive:
            for file in files:
                archive.write(file, folder.name + "/" + file.relative_to(folder).as_posix())
        with zipfile.ZipFile(candidate) as archive:
            bad = archive.testzip()
            if bad or len(archive.infolist()) != len(files):
                raise ValueError(f"Archive verification failed: {bad}")
        os.replace(candidate, output)
        print(f"{output}  {len(files)} files  {output.stat().st_size:,} bytes")
    finally:
        candidate.unlink(missing_ok=True)

if __name__ == "__main__":
    main()
