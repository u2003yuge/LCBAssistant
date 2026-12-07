"""Inspect pixel-only glyph-row localization and OCR without changing inference."""
import argparse
import json
from pathlib import Path
import sys

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native.node_label_review import glyph_row_crop
from recognition.native.paddleocr_recognizer import recognize_crops_batch


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('images', nargs='+', type=Path)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--widths', nargs='+', type=int, default=[96,128,192])
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    records, crops, owners = [], [], []
    for index, path in enumerate(args.images):
        image = cv2.imdecode(np.fromfile(path, dtype=np.uint8), cv2.IMREAD_COLOR)
        if image is None:
            raise ValueError(f'Cannot decode {path}')
        localized = glyph_row_crop(image)
        record = {'index':index, 'localized':localized is not None, 'variants':[]}
        records.append(record)
        views = [('raw', image)]
        if localized is not None:
            tight, bounds = localized
            record['bounds'] = bounds
            views += [('glyph-row',tight), ('glyph-row-up',cv2.resize(tight,None,fx=3,fy=3,interpolation=cv2.INTER_CUBIC))]
            gray = cv2.cvtColor(tight, cv2.COLOR_BGR2GRAY)
            views.append(('glyph-row-gray',cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)))
        for name, view in views:
            crops.append(view)
            owners.append((record,name))
            cv2.imencode('.png',view)[1].tofile(args.output/f'{index}-{name}.png')
    for width in args.widths:
        if width < 48 or width > 512:
            raise ValueError('OCR widths must be between 48 and 512')
        for (record,name),(raw,score) in zip(owners,recognize_crops_batch(crops,max_width=width)):
            record['variants'].append({'name':name,'width':width,'text':raw,'confidence':float(score)})
    payload = json.dumps(records,ensure_ascii=False,indent=2)
    (args.output/'report.json').write_text(payload,encoding='utf-8')
    print(payload)


if __name__ == '__main__':
    main()
