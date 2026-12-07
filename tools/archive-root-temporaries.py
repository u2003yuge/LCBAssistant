"""Recoverably move only untracked root diagnostic scratch files outside repo."""
import argparse
import hashlib
import json
import re
import shutil
import subprocess
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PATTERN = re.compile(r'^(?:\.(?:ab|audit|base|batch|bench|blind|case|diag|eval|inspect|latest|native|ocr|one|p2b|p3j|reduce|run|special|tmp|z70)[\w.-]*\.(?:json|txt)|tmp[-_][\w.-]+\.(?:json|png))$')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--apply',action='store_true')
    args = parser.parse_args()
    names = subprocess.check_output(['git','ls-files','--others','--exclude-standard','-z'],cwd=ROOT).decode('utf8').split('\0')
    paths = [ROOT/name for name in names if '/' not in name and '\\' not in name and PATTERN.fullmatch(name)]
    archive = ROOT.parent/'outputs'/'temporary-archive'/datetime.now().strftime('%Y%m%d-%H%M%S')
    items = [{'name':p.name,'bytes':p.stat().st_size,'sha256':hashlib.sha256(p.read_bytes()).hexdigest()} for p in paths]
    print(json.dumps({'apply':args.apply,'destination':str(archive.relative_to(ROOT.parent)),'files':items},indent=2))
    if args.apply:
        archive.mkdir(parents=True,exist_ok=False)
        (archive/'manifest.json').write_text(json.dumps(items,indent=2),encoding='utf8')
        for path in paths:
            if path.resolve().parent != ROOT.resolve() or not path.is_file():
                raise ValueError('refusing a non-root or non-file target')
            shutil.move(str(path),str(archive/path.name))
