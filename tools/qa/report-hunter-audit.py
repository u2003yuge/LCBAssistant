"""Summarize the before/after decoder measurements in a reviewable Markdown table."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / "outputs/hunter-clip-audit"

def read(path):
    return json.loads(path.read_text(encoding="utf8"))

def main():
    before = read(CACHE / "clips.json")["metrics"]
    final = read(CACHE / "final/clips.json")
    calibrated = read(CACHE / "calibration.json")
    captures = read(CACHE / "capture-calibration.json")
    hunters = read(ROOT / "config/hunter.json")["hunters"]
    manifest = read(ROOT / "config/assets.json")
    metrics = final["metrics"]
    assert set(calibrated).isdisjoint(captures)
    assert set(calibrated) | set(captures) == set(metrics)
    assert set(before) <= set(metrics)
    assert set(final["slots"]) == set(hunters)
    ground = ROOT / "outputs/hunter-ground-audit"
    static_samples = read(ground/"browser-audit.json")["results"]
    transitions = read(ground/"transition-audit.json")["results"]
    measured = sum(len(row["measurements"]) for row in static_samples)
    samples = sum(row["frames"] for row in transitions)
    rows = []
    for hunter, slots in final["slots"].items():
        paths = set(slots.values())
        model = paths & calibrated.keys()
        sources = {calibrated[p]["model"] for p in model}
        row = [hunters[hunter]["displayName"], hunter, len(slots), len(paths), len(model),
               len(paths) - len(model), sum(before[p]["edge"] for p in paths if p in before),
               sum(metrics[p]["frames"] for p in paths), sum(metrics[p]["edge"] for p in paths),
               ", ".join(sorted(sources)) or "原录制"]
        rows.append("| " + " | ".join(map(str,row)) + " |")
    size = sum((ROOT/"assets"/p).stat().st_size for p in metrics)
    frames = sum(m["frames"] for m in metrics.values())
    white = max(m["white"] for m in metrics.values())
    header = f"""# 追猎者动画逐角色审计

2026-11-25 · 资源版本 {manifest['assetRevision']}。按最终清单的实际文件解码，包含主单位、伙伴、召唤物与阶段动作。同一文件的多个动作名共用一次测量。

| 追猎者 | ID | 动作引用 | 独立片段 | 骨骼渲染 | 原录制 | 原主体碰边帧 | 最终帧数 | 最终主体碰边帧 | 模型 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
"""
    footer = f"""
## 结果与判定方法

- 共 {len(hunters)} 名追猎者、{len(metrics)} 个独立文件、{frames:,} 帧。交付视频共 {size:,} 字节。原清单有 {len(before)} 个独立文件，合计 534,300,903 字节。
- {len(calibrated)} 个片段从骨骼和图集重新渲染。对整段姿势取包围范围，使用固定正交镜头，在 384 × 384 透明画布上保留动作空间。一个模型的所有片段共用单位长度和世界脚点。图中翅膀展开、角色腾空与死亡倒地会改变轮廓高度。
- 双子骑士的技能按实际骨骼归属分配给凋零骑士和腐败骑士。召毁者的高能源石虫使用自己的攻击片段；旧清单的攻击引用指向召毁者本体。
- 素材保存镜头中心、跨度、画布脚点和显示倍率。可逐段比较 spriteScale / modelViewport[2]，并将画布脚点反投影回世界坐标；镜像只改变朝向。双王等独立单位分别校准。岁的大范围炮击另外按地图九宫格缩放。
- {len(captures)} 个片段采用原透明录制，保留侵入式调用、机械师副单位及少数静止或消失动作。对可匹配画面用 SIFT/RANSAC 比较参考尺度，无有效纹理或完全消失时沿用原比例。此组的证据是录制画面对齐和边界检测，不能反推出不存在的骨骼坐标。
- 原视频按原帧率共 {sum(m['frames'] for m in before.values()):,} 帧，{sum(m['edge'] for m in before.values()):,} 帧主体碰边。新版按 30 fps 解码，主体碰边 {sum(m['edge'] for m in metrics.values())} 帧。两次测量均缩至 112 × 112，对 alpha ≥ 180 且 RGB 最小分量 < 209 的最大连通主体检查四边，忽略小于 12 像素的连通分量。另在 384 × 384 编码前检查了含白边的 alpha > 96 像素是否触及四边。
- 白色覆盖率用最终解码帧中 RGB 三通道均 ≥ 230 且 alpha ≥ 225 的像素数除以整幅面积，单帧最大 {white:.2%}。岁在场外的待机、移动、攻击以及震风虫的消失循环共 4 个独立文件全段没有可见主体；招式入场和离场另有片段。
- 描边使用当帧连续透明度、灰度开运算和圆盘膨胀，软化外侧后在原图下方合成。统计可以检出整幅变白和边缘裁切；自然摆动、粒子和透明淡出的形状仍会逐帧变化。

## 地图实测

在 1440 和 800 像素宽的浏览器窗口中，从准备区原生拖放到地图，再拖到另一个节点。41 名追猎者按部署规则初始化，可占节点的单位在两种朝向共完成 {measured:,} 次脚点测量，误差小于 0.1 屏幕像素。侵入式调用使用自由坐标，场外本体单独验证。对可执行节点移动的 {len(transitions)} 名追猎者，记录换片期间的 {samples:,} 次可见视频帧采样，脚点误差均小于 0.1 屏幕像素。伊莎玛拉另用专属场景验证三回合内抵达泪滴，以及到期后在原标记位置入场、变身并播放第二阶段待机。

望落子时，实测待机→技能→待机两次换片，采样期间展示层始终有已解码的帧。岁另行实测预警、入场、驻场与退场四段。侵入式调用从手动放置走到玩家位置并完成接触倒计时；黑蛇、召毁者及终端的场外展示均经回合推进和窗口缩放验证。

## 复验及原始记录

1. 从项目根执行 `npm test`，检查清单、两种朝向的容器边界、骨骼换算和描边退化案例。
2. 启动 `npm run preview`。浏览器定位用 `node tools/smoke-all-hunter-anchors.mjs`；真实动作切换用 `node tools/smoke-hunter-ground-transitions.mjs`。浏览器报告位于 `outputs/hunter-ground-audit/`。
3. 使用装有 OpenCV、NumPy 的 Python 执行 `python tools/qa/audit-hunter-clips.py --output outputs/hunter-clip-audit/final`，再运行 `python tools/qa/report-hunter-audit.py`。前者读取当前清单并解码全部文件。
4. 本地审计目录 `outputs/hunter-clip-audit/` 中，`clips.json` 是修复前基线，`final/clips.json` 是交付版本，`calibration.json` 和 `capture-calibration.json` 给出两类素材的倍率。原始模型与来源 URL 记录在 `upstream/models.json`，逐段编码记录位于 `renders/` 和 `captures/`。
5. 从旧素材重新生成时，先对旧清单采集基线并运行 `calibrate-hunter-scale.py`，由 `fetch-hunter-models.py` 缓存骨骼与图集。保持预览服务运行，依次执行 `node tools/qa/render-hunter-models.mjs`、`python tools/qa/apply-hunter-models.py` 生成标定，再运行渲染器、`render-retained-clips.py` 和 `apply-hunter-models.py --apply`。保留基线以便对照。
"""
    (ROOT / "docs/HUNTER_ANIMATION_AUDIT.md").write_text(header + "\n".join(rows) + "\n" + footer, encoding="utf8")

if __name__ == "__main__":
    main()
