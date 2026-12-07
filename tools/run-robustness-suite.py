"""Run isolated dataset and augmentation experiments serially for timing."""
import argparse
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--bundle',type=Path,default=ROOT.parent/'blackstream-map-reproduction-20260906/blackstream-map-reproduction-20260906')
    parser.add_argument('--tag',default='task113')
    parser.add_argument('--reviewed',action='store_true')
    parser.add_argument('--input-mode', choices=['normalized','source'], default='normalized')
    args = parser.parse_args()
    jobs = [('complex', ['--datasets','complex-391']), ('ideal',['--datasets','ideal-252'])]
    if args.reviewed:
        jobs.insert(0,('reviewed-full',[]))
    jobs += [(kind, ['--uniform','--limit','50','--augmentation',kind])
             for kind in ('none','letterbox','lowres','dim','occlusion')]
    for name, options in jobs:
        subprocess.run([sys.executable,str(ROOT/'tools/evaluate-blackstream-reproduction.py'),str(args.bundle),
                        '--progress','100','--input-mode',args.input_mode,'--output',str(ROOT.parent/f'outputs/{args.tag}-{name}.json'),*options],cwd=ROOT,check=True)
