"""Render the real inter-node domain-recognition pipeline stage by stage.

Input images and pixel-only inference evidence come from an existing evaluation
report. Labels are read only after inference to select failed Hope cases and to
draw the optional final comparison; they never enter feature extraction.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native.domain_tile_consensus import bank, candidate_geometry  # noqa: E402
from recognition.native.domain_tile_evidence import TILE_BITS  # noqa: E402
from recognition.native.frame_geometry import normalize_capture  # noqa: E402

BUNDLE_DEFAULT = ROOT.parent / "blackstream-map-reproduction-20260906" / "blackstream-map-reproduction-20260906"
REPORT_DEFAULT = ROOT.parent / "outputs" / "task121-hope-prior.json"
OUTPUT_DEFAULT = ROOT.parent / "outputs" / "task123-domain-pipeline"
FONT_PATH = Path(r"C:\Windows\Fonts\msyh.ttc")
FONT = ImageFont.truetype(str(FONT_PATH), 18) if FONT_PATH.exists() else ImageFont.load_default()
SMALL = ImageFont.truetype(str(FONT_PATH), 13) if FONT_PATH.exists() else ImageFont.load_default()
TINY = ImageFont.truetype(str(FONT_PATH), 11) if FONT_PATH.exists() else ImageFont.load_default()
SIZE = 40
DISPLAY_TILE = 100


def node_id(slot):
    column, row = map(int, slot)
    return f"node:r{row + 1}c{column + 1}"


def draw_text(draw, xy, text, color=(255, 255, 255, 255), anchor="la", font=SMALL):
    bounds = draw.textbbox(xy, text, font=font, anchor=anchor)
    draw.rectangle((bounds[0] - 3, bounds[1] - 1, bounds[2] + 3, bounds[3] + 1), fill=(10, 13, 18, 215))
    draw.text(xy, text, font=font, anchor=anchor, fill=color)


def normalize_u8(values, percentile=99.0):
    values = np.asarray(values, np.float32)
    scale = float(np.percentile(np.abs(values), percentile))
    return np.uint8(np.clip(values / max(scale, 1e-6) * 127 + 128, 0, 255))


def magnitude_u8(values):
    scale = float(np.percentile(values, 99.0))
    return np.uint8(np.clip(values / max(scale, 1e-6) * 255, 0, 255))


def orientation_bgr(gx, gy, mask=None):
    magnitude, angle = cv2.cartToPolar(gx, gy, angleInDegrees=True)
    hsv = np.zeros((*gx.shape, 3), np.uint8)
    hsv[:, :, 0] = np.uint8(angle / 2)
    hsv[:, :, 1] = 235
    hsv[:, :, 2] = magnitude_u8(magnitude)
    if mask is not None:
        hsv[:, :, 2] = np.uint8(hsv[:, :, 2].astype(np.float32) * mask)
    return cv2.cvtColor(hsv, cv2.COLOR_HSV2BGR)


def extract_cell_stages(frame, centers, pitch):
    ids = list(centers)
    slots = np.array([list(map(int, ident.removeprefix("node:r").split("c")))[::-1] for ident in ids])
    origin = np.median(np.asarray(list(centers.values())) - (slots - 1) * pitch, axis=0)
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    _, mask = bank(SIZE)
    coords = np.arange(SIZE, dtype=np.float32) * pitch / SIZE
    xx, yy = np.meshgrid(coords, coords)
    cells = []
    for row in range(int(slots[:, 1].min()) - 1, int(slots[:, 1].max()) + 1):
        for column in range(int(slots[:, 0].min()) - 1, int(slots[:, 0].max()) + 1):
            x, y = origin + (np.array([column, row]) - 1) * pitch
            if x < 0 or y < 0 or x + pitch >= gray.shape[1] or y + pitch >= gray.shape[0]:
                continue
            patch = cv2.remap(gray, xx + np.float32(x), yy + np.float32(y), cv2.INTER_LINEAR)
            smooth = cv2.GaussianBlur(patch.astype(np.float32), (0, 0), 1.0)
            gx = cv2.Sobel(smooth, cv2.CV_32F, 1, 0)
            gy = cv2.Sobel(smooth, cv2.CV_32F, 0, 1)
            magnitude = np.hypot(gx, gy)
            denominator = np.maximum(magnitude, 4.0)
            cells.append({
                "slot": [column, row], "box": [float(x), float(y), float(pitch), float(pitch)],
                "gray": patch, "smooth": smooth, "gx": gx, "gy": gy, "magnitude": magnitude,
                "orientation": np.stack((gx / denominator, gy / denominator), axis=-1),
                "orientationBgr": orientation_bgr(gx, gy),
                "maskedOrientationBgr": orientation_bgr(gx, gy, mask),
            })
    return cells, slots, origin, mask


def stage_image(cell, stage, mask):
    if stage == "gray":
        return cv2.cvtColor(np.uint8(cell["gray"]), cv2.COLOR_GRAY2BGR)
    if stage == "smooth":
        return cv2.cvtColor(np.uint8(np.clip(cell["smooth"], 0, 255)), cv2.COLOR_GRAY2BGR)
    if stage == "sobel-x":
        return cv2.applyColorMap(normalize_u8(cell["gx"]), cv2.COLORMAP_TWILIGHT_SHIFTED)
    if stage == "sobel-y":
        return cv2.applyColorMap(normalize_u8(cell["gy"]), cv2.COLORMAP_TWILIGHT_SHIFTED)
    if stage == "magnitude":
        return cv2.applyColorMap(magnitude_u8(cell["magnitude"]), cv2.COLORMAP_INFERNO)
    if stage == "orientation":
        return cell["orientationBgr"]
    if stage == "mask":
        return cv2.cvtColor(np.uint8(mask * 255), cv2.COLOR_GRAY2BGR)
    if stage == "masked-orientation":
        return cell["maskedOrientationBgr"]
    raise ValueError(stage)


def render_atlas(cells, stage, mask, title, note):
    columns = sorted({cell["slot"][0] for cell in cells})
    rows = sorted({cell["slot"][1] for cell in cells})
    header = 76
    canvas = Image.new("RGB", (len(columns) * DISPLAY_TILE, header + len(rows) * DISPLAY_TILE), (15, 18, 22))
    draw = ImageDraw.Draw(canvas, "RGBA")
    draw.text((14, 9), title, font=FONT, fill=(255, 255, 255))
    draw.text((14, 39), note, font=SMALL, fill=(205, 215, 225))
    col_index, row_index = {value: i for i, value in enumerate(columns)}, {value: i for i, value in enumerate(rows)}
    for cell in cells:
        column, row = cell["slot"]
        x, y = col_index[column] * DISPLAY_TILE, header + row_index[row] * DISPLAY_TILE
        tile = cv2.resize(stage_image(cell, stage, mask), (DISPLAY_TILE, DISPLAY_TILE), interpolation=cv2.INTER_NEAREST)
        tile = Image.fromarray(cv2.cvtColor(tile, cv2.COLOR_BGR2RGB))
        canvas.paste(tile, (x, y))
        draw.rectangle((x, y, x + DISPLAY_TILE - 1, y + DISPLAY_TILE - 1), outline=(90, 100, 112, 220), width=1)
        draw_text(draw, (x + 4, y + 4), f"cell c{column} r{row}", font=TINY)
    return canvas


def render_grid(frame, sample, cells, origin):
    canvas = Image.fromarray(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)).convert("RGBA")
    draw = ImageDraw.Draw(canvas, "RGBA")
    pitch = float(sample["pitch"])
    for cell in cells:
        x, y, width, height = cell["box"]
        draw.rectangle((x, y, x + width, y + height), outline=(90, 200, 240, 190), width=2)
        draw_text(draw, (x + 4, y + 4), f"c{cell['slot'][0]} r{cell['slot'][1]}", (130, 235, 255), font=TINY)
    for ident, (x, y) in sample["centers"].items():
        radius = max(6, round(pitch * .08))
        draw.ellipse((x - radius, y - radius, x + radius, y + radius), outline=(255, 205, 60, 240), width=3)
    draw.rectangle((8, 7, 735, 67), fill=(10, 13, 18, 225))
    draw.text((18, 13), "步骤1：拟合节点网格与四节点间采样格", font=FONT, fill=(255, 255, 255))
    draw.text((18, 41), f"pitch={pitch:.2f}px · origin=({origin[0]:.1f},{origin[1]:.1f}) · 青框=实际采样格",
              font=SMALL, fill=(215, 225, 235))
    return canvas.convert("RGB")


def render_mask_explanation(mask):
    scaled = cv2.resize(np.uint8(mask * 255), (520, 520), interpolation=cv2.INTER_NEAREST)
    canvas = Image.new("RGB", (960, 600), (15, 18, 22))
    canvas.paste(Image.fromarray(cv2.cvtColor(scaled, cv2.COLOR_GRAY2RGB)), (30, 60))
    draw = ImageDraw.Draw(canvas, "RGBA")
    draw.text((28, 15), "步骤8：固定40×40干扰遮罩", font=FONT, fill=(255, 255, 255))
    notes = [
        "白色：保留，参与方向向量点积", "黑色：屏蔽，不参与评分",
        "四个圆角：去除节点图标/光圈", "顶部左右区域：去除节点文字侵入",
        "同一个遮罩同时用于截图格区和14张Alpha模板。",
    ]
    for index, note in enumerate(notes):
        draw.text((585, 95 + index * 48), note, font=SMALL, fill=(220, 228, 236))
    return canvas


def render_template_bank(mask):
    columns, rows, tile = 7, 2, 135
    canvas = Image.new("RGB", (columns * tile, 66 + rows * tile), (15, 18, 22))
    draw = ImageDraw.Draw(canvas, "RGBA")
    draw.text((14, 8), "发布素材Alpha → 高斯/Sobel方向 → 四角遮罩后的14类模板", font=FONT,
              fill=(255, 255, 255))
    vectors, _ = bank(SIZE)
    for ordinal, tile_id in enumerate(TILE_BITS):
        vector = vectors["orientation"][ordinal].reshape(SIZE, SIZE, 2)
        gx, gy = vector[:, :, 0], vector[:, :, 1]
        visual = orientation_bgr(gx, gy, mask)
        visual = cv2.resize(visual, (tile, tile), interpolation=cv2.INTER_NEAREST)
        x, y = ordinal % columns * tile, 66 + ordinal // columns * tile
        canvas.paste(Image.fromarray(cv2.cvtColor(visual, cv2.COLOR_BGR2RGB)), (x, y))
        draw.rectangle((x, y, x + tile - 1, y + tile - 1), outline=(100, 110, 125), width=1)
        draw_text(draw, (x + 5, y + 5), f"area_tile_{tile_id} / bits={TILE_BITS[tile_id]:04b}", font=TINY)
    return canvas


def render_cell_responses(frame, sample, cells):
    canvas = Image.fromarray(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)).convert("RGBA")
    draw = ImageDraw.Draw(canvas, "RGBA")
    scores = np.asarray(sample["analysis"]["tileScores"]["signed"], np.float32)
    tile_ids = list(TILE_BITS)
    for cell, score_row in zip(cells, scores):
        best_index = int(np.argmax(score_row))
        score = float(score_row[best_index])
        x, y, width, height = cell["box"]
        strength = int(np.clip((score + .10) / .55, 0, 1) * 210)
        draw.rectangle((x, y, x + width, y + height), fill=(35, 185, 235, max(18, strength // 3)),
                       outline=(35, 185, 235, max(90, strength)), width=2)
        draw_text(draw, (x + width / 2, y + height / 2), f"tile {tile_ids[best_index]}\n{score:+.3f}",
                  (120, 235, 255), "mm", TINY)
    draw.rectangle((8, 7, 770, 67), fill=(10, 13, 18, 225))
    draw.text((18, 13), "步骤10：每格与14类方向模板做归一化点积", font=FONT, fill=(255, 255, 255))
    draw.text((18, 41), "框内显示该格Top-1边界类型与相似度；候选中心会读取其期望类型对应分数",
              font=SMALL, fill=(215, 225, 235))
    return canvas.convert("RGB")


def render_candidate_contributions(frame, sample, cells, slots):
    canvas = Image.fromarray(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)).convert("RGBA")
    draw = ImageDraw.Draw(canvas, "RGBA")
    prior = sample["analysis"]["hopePrior"]
    prediction = sample["analysis"]["variants"]["hope-prior-signed-mean"]
    selected = prediction["top1"]
    candidates, indices = candidate_geometry(
        list(sample["centers"]), slots, cells, center_ids=prior["emptyNodeIds"],
        metrics=("manhattan",), radii=(prior["radius"],))
    score_matrix = np.asarray(sample["analysis"]["tileScores"]["signed"], np.float32)
    selected_index = next(index for index, candidate in enumerate(candidates) if candidate["nodeId"] == selected)
    expected_indices = indices[selected_index]
    tile_ids = list(TILE_BITS)
    contributions = []
    for cell_index, (cell, expected_index) in enumerate(zip(cells, expected_indices)):
        if expected_index < 0:
            continue
        score = float(score_matrix[cell_index, expected_index])
        contributions.append(score)
        x, y, width, height = cell["box"]
        color = (55, 225, 115, 215) if score >= 0 else (255, 75, 75, 215)
        draw.rectangle((x, y, x + width, y + height), fill=(*color[:3], 35), outline=color, width=3)
        draw_text(draw, (x + width / 2, y + height / 2), f"期望 {tile_ids[expected_index]}\n{score:+.3f}",
                  color, "mm", TINY)
    center = sample["centers"].get(selected)
    if center:
        x, y = center
        radius = max(14, round(sample["pitch"] * .18))
        draw.ellipse((x - radius, y - radius, x + radius, y + radius), outline=(255, 210, 45, 255), width=5)
        draw_text(draw, (x, y - radius - 8), f"候选中心 {selected.removeprefix('node:')}", (255, 225, 90), "ms", FONT)
    mean = float(np.mean(contributions)) if contributions else 0.0
    draw.rectangle((8, 7, 805, 67), fill=(10, 13, 18, 225))
    draw.text((18, 13), "步骤11：由空节点中心+难度半径生成期望边界并累计", font=FONT, fill=(255, 255, 255))
    draw.text((18, 41), f"{selected} · 曼哈顿r={prior['radius']} · 可见格={len(contributions)} · mean={mean:+.4f}",
              font=SMALL, fill=(215, 225, 235))
    return canvas.convert("RGB")


def render_final(frame, sample, label):
    canvas = Image.fromarray(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)).convert("RGBA")
    draw = ImageDraw.Draw(canvas, "RGBA")
    prediction = sample["analysis"]["variants"]["hope-prior-signed-mean"]
    predicted = set(prediction["affectedNodeHypothesis"])
    truth = {node_id(slot) for slot in label["domainSlots"]}
    radius = max(10, round(sample["pitch"] * .16))
    for ident, (x, y) in sample["centers"].items():
        if ident in predicted and ident in truth:
            color = (255, 220, 65, 255)
        elif ident in predicted:
            color = (255, 75, 75, 255)
        elif ident in truth:
            color = (65, 235, 120, 255)
        else:
            color = (145, 145, 145, 125)
        draw.ellipse((x - radius, y - radius, x + radius, y + radius), outline=color, width=4)
    draw.rectangle((8, 7, 775, 67), fill=(10, 13, 18, 225))
    draw.text((18, 13), "步骤12：Top-1隐含中心转换为受影响节点集合", font=FONT, fill=(255, 255, 255))
    draw.text((18, 41), "黄色=正确覆盖 · 红色=误报 · 绿色=漏报；真值仅在推理完成后叠加",
              font=SMALL, fill=(215, 225, 235))
    return canvas.convert("RGB")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--report", type=Path, default=REPORT_DEFAULT)
    parser.add_argument("--bundle", type=Path, default=BUNDLE_DEFAULT)
    parser.add_argument("--output", type=Path, default=OUTPUT_DEFAULT)
    parser.add_argument("--record-id", action="append", default=[])
    args = parser.parse_args()

    report = json.loads(args.report.read_text(encoding="utf8"))
    label_payload = json.loads((args.bundle / "annotations" / "ideal" / "human-review-normalized.json").read_text(encoding="utf8"))
    labels = {record["id"]: record for record in label_payload["records"]}
    manifest = json.loads((args.bundle / "dataset-manifest.json").read_text(encoding="utf8"))
    paths = {item["recordId"]: args.bundle / item["image"] for item in manifest["records"]}
    args.output.mkdir(parents=True, exist_ok=True)
    rendered = []
    shared_template_saved = False

    for sample in report["samples"]:
        label = labels.get(sample["recordId"])
        if not label or label.get("kind") != "hope":
            continue
        prediction = sample["analysis"]["variants"].get("hope-prior-signed-mean")
        if not prediction:
            continue
        truth = {node_id(slot) for slot in label.get("domainSlots", [])}
        predicted = set(prediction.get("affectedNodeHypothesis", []))
        if args.record_id:
            if sample["recordId"] not in args.record_id:
                continue
        elif predicted == truth:
            continue

        source = cv2.imdecode(np.fromfile(paths[sample["recordId"]], np.uint8), cv2.IMREAD_COLOR)
        frame, geometry = normalize_capture(source)
        cells, slots, origin, mask = extract_cell_stages(frame, sample["centers"], float(sample["pitch"]))
        folder = args.output / f"{len(rendered) + 1:03d}-{sample['recordId']}"
        folder.mkdir(parents=True, exist_ok=True)
        render_grid(frame, sample, cells, origin).save(folder / "01-grid-fit-and-cells.png")
        stages = [
            ("gray", "步骤2：逐格转灰度", "输入是每个四节点间方格重采样后的40×40灰度块"),
            ("smooth", "步骤3：高斯平滑", "GaussianBlur sigma=1.0，抑制压缩噪点与粒子尖峰"),
            ("sobel-x", "步骤4：Sobel X带符号梯度", "正负方向分别保留；中灰接近0"),
            ("sobel-y", "步骤5：Sobel Y带符号梯度", "正负方向分别保留；中灰接近0"),
            ("magnitude", "步骤6：梯度幅值", "sqrt(gx²+gy²)，仅用于归一化和诊断"),
            ("orientation", "步骤7：归一化方向特征", "(gx,gy)/max(幅值,4)；颜色=方向，亮度=强度"),
            ("mask", "步骤8b：每个格区实际使用的遮罩", "白色参与评分，黑色四角与顶部文字带被清零"),
            ("masked-orientation", "步骤9：遮罩后的方向特征", "该二维向量展平、L2归一化后与模板矩阵相乘"),
        ]
        for index, (key, title, note) in enumerate(stages, start=2):
            render_atlas(cells, key, mask, title, note).save(folder / f"{index:02d}-{key}.png")
        render_mask_explanation(mask).save(folder / "08a-mask-explanation.png")
        render_cell_responses(frame, sample, cells).save(folder / "10-cell-template-responses.png")
        render_candidate_contributions(frame, sample, cells, slots).save(folder / "11-candidate-contributions.png")
        render_final(frame, sample, label).save(folder / "12-final-region.png")
        (folder / "pipeline-evidence.json").write_text(json.dumps({
            "recordId": sample["recordId"], "normalization": geometry,
            "pitch": sample["pitch"], "origin": origin.tolist(), "cellCount": len(cells),
            "difficultyEvidence": sample["analysis"].get("difficultyEvidence"),
            "hopePrior": sample["analysis"]["hopePrior"],
            "prediction": prediction,
            "algorithm": "fitted grid -> 40x40 inter-node cells -> grayscale -> Gaussian sigma1 -> signed Sobel -> normalized orientation -> corner/text mask -> L2 normalized 14-template dot products -> fixed Manhattan hypothesis",
            "truthUsage": "domainSlots are loaded after inference and used only in 12-final-region.png",
        }, ensure_ascii=False, indent=2), encoding="utf8")
        if not shared_template_saved:
            render_template_bank(mask).save(args.output / "shared-14-template-direction-bank.png")
            shared_template_saved = True
        rendered.append(folder)

    links = []
    for folder in rendered:
        images = sorted(folder.glob("*.png"))
        links.append(f'<section><h2>{folder.name}</h2>' + "".join(
            f'<figure><a href="{folder.name}/{image.name}"><img src="{folder.name}/{image.name}"></a>'
            f'<figcaption>{image.stem}</figcaption></figure>' for image in images) + "</section>")
    (args.output / "index.html").write_text(
        '<!doctype html><html lang="zh"><meta charset="utf-8"><title>实托邦识别逐步可视化</title>'
        '<style>body{font:14px sans-serif;background:#14171b;color:#eee;margin:20px}a{color:#70d8ee}'
        'section{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,620px),1fr));gap:16px}'
        'h2{grid-column:1/-1}figure{margin:0}img{width:100%;height:auto;background:#0f1114}'
        'figcaption{padding:5px 0 10px}</style><h1>实托邦区域识别：真实算法逐步输出</h1>'
        '<p><a href="shared-14-template-direction-bank.png">查看共享的14类方向模板库</a>。默认展示任务121的三张失败样本。</p>'
        + "".join(links) + "</html>", encoding="utf8")
    print(json.dumps({"rendered": len(rendered), "output": str(args.output),
                      "records": [folder.name for folder in rendered]}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
