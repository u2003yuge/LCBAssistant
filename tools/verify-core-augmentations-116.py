"""Sequential isolated core regressions; no competing timing processes."""
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
for augmentation in ('letterbox', 'lowres', 'dim', 'occlusion'):
    print(f'Atlas verification: {augmentation}', flush=True)
    subprocess.run([sys.executable, 'tools/evaluate-scale-core-116.py', '--verify-atlas',
                    '--augmentation', augmentation, '--output',
                    f'../outputs/task116-atlas-{augmentation}.json'], cwd=ROOT, check=True)
