"""Sequential fresh-pixel validation and diagnostic generation."""
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
for augmentation in ('none', 'lowres'):
    subprocess.run([sys.executable, 'tools/evaluate-domain-consensus-117.py', '--compact', '--multiscale',
                    '--augmentation', augmentation, '--visual-every', '12', '--output',
                    f'../outputs/task117-final-{augmentation}.json'], cwd=ROOT, check=True)
