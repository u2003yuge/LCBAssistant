# MAA 风格黑流树海识别：干净实现方案

本文把当前项目的识别链路重新收敛为一条可验证、可替换的流水线。它与正式运行时 API 解耦，实验脚本 `tools/maa-clean-pipeline-experiment.py` 用来验证各阶段的输入、输出和坐标，不把实验性普通模板代理误当作 MAA 的最终 OCR 方案。

## 一句话结论

黑流树海的可靠识别应以 MAA 的固定 1280×720 网格为骨架：整图一次生成模板 score atlas，空节点和道路几何负责构造/占用，特殊节点使用独立模板，普通节点使用“图标候选 + 行级中文 OCR + 构造允许集合”融合，当前位置单独扫描并吸附到有效格；低置信度必须输出 `unknown`/`ambiguous`，而不是强行 Top-1。

## 1. 阶段边界与契约

每一帧只接收解码后的像素和显式配置，不读取文件名语义、同名 Markdown、localStorage、历史结果或记忆库。标注只能在盲测评分阶段读取。

```text
FrameNormalizer
  -> {image1280x720, mapRoi, hudRois}
Grid/Construction Stage
  -> Top-3 {constructionId, floor, validMask, edges, subScores, margin, ambiguous}
Atlas Stage
  -> 每个模板一张 score map（模板只准备一次）
Node Stage
  -> 每个有效格 {iconCandidates, ocrCandidates, decision, confidence, evidence}
Player Stage
  -> {markerEvidence, snappedGrid, confidence}，不参与普通节点竞争
Stabilizer
  -> 连续帧确认、移动事件、冲突/拒识状态
```

## 2. 固定网格与构造识别

`config/map-constructions.json` 是构造目录的唯一结构来源。候选构造包含楼层、行列、有效节点集合、道路边和起点。固定 MAA 种子只决定像素坐标，不决定某一格一定有语义节点。

对候选构造 `C` 输出四类独立证据：

1. `validMask`：候选有效格与空节点/节点存在性的一致性；矩形网格中的 hole 不进入语义 Top-1。
2. `geometry`：节点中心到固定种子的残差、行列数量、整体平移和有效格覆盖率。
3. `edges`：候选道路边在 Canny/Sobel 二值图上的距离变换或 Chamfer 代价。
4. `specialNodes`：终点、Boss、险路小径等特殊模板在候选格的独立命中。

联合分数必须保留子分数：

```text
joint = .65 * geometry + .25 * validMask + .04 * edges + .06 * specialNodes
```

权重只作为初始值，后续以消融实验调整；当 Top-1 分数低于门槛或与 Top-2 margin 不足时返回 `ambiguous=true`。

## 3. Score atlas 与节点语义

地图 ROI 对每张 MAA 模板只调用一次 `cv2.matchTemplate`，查询阶段只在固定格附近读取 score map。查询函数必须明确处理“绝对画布坐标 -> ROI 局部坐标”的转换，避免历史上的整格偏移。

模板角色严格分离：

- `empty`：存在性和网格锚点；
- `special`：险路尽头、Boss、险路小径等高辨识度节点；
- `ordinary`：只生成图标候选，不能单独冒充 OCR 结果；
- `current_marker`：仅用于玩家 Stage；
- `node_marker`：线人、流窜居民等叠加标记，不参与基础节点类别竞争。

有效格的决策顺序：

```text
special template
  -> ordinary icon candidate + row OCR + allowed-set
  -> empty template
  -> unknown
```

图标与 OCR 冲突、Top-2 margin 太小或只存在弱证据时，输出 `ambiguous`。普通节点 OCR 应按 MAA 的行级文字区域处理：先检测文字行，再按 x 坐标归属到固定列，使用中文白名单和编辑距离/置信度约束；不能把宽泛 ROI 的乱码直接当语义。

## 4. 玩家当前位置

当前位置模板组独立扫描整张地图：`current_marker`、`cursor_tip` 以及后续补充的 cursor 素材分别生成候选。选出满足阈值和空间一致性的候选后，吸附到最近的有效固定格；若最近格距离过大或多个候选冲突，返回 `unknown`。玩家 marker 永远不进入 ordinary 模板列表。

## 5. 稳定化和事件

单帧结果先进入 observation/session，再由连续帧稳定器确认。移动事件要求前后两帧的吸附格不同且新格证据达到稳定次数；追猎者状态机只消费已确认的玩家移动，不消费单帧低置信度结果。

## 6. 性能顺序

1. 解码、alpha mask、模板灰度/梯度版本预加载并缓存；
2. 地图 ROI 一次生成 score atlas；
3. 先用空节点/颜色/边缘做廉价粗筛；
4. 只对 Top-K 模板和低 margin 格执行精匹配；
5. 模板级和 ROI 级并行，但限制 worker 数，避免 OpenCV 线程过度竞争；
6. ORB/AKAZE/GMS 只作为低 margin 的结构回退和诊断工具。

当前 clean 实验在 1280×720 单图上生成 24 张 atlas 约 180–195ms；这只是模板阶段耗时，不代表正式全量盲测端到端耗时。

## 7. 当前实验边界

`tools/maa-clean-pipeline-experiment.py` 已实现固定网格、有效性 mask、一次性 atlas、特殊/普通/空节点角色分离和当前位置独立吸附。普通节点仍标记为 `ordinary-template-proxy`，因为真正的行级 OCR 尚未接入；该脚本不能被解释为最终准确率。

本轮在 `3j_8`、`2b_1`、`4a_9`、`5e` 上验证了：无效矩形格被标记为 `hole`，当前位置模板可以独立命中并吸附到固定格，atlas 局部坐标转换已统一。它们是链路诊断结果，不替代全量盲测基线。

## 8. 实施顺序

1. 将本实验中的 atlas/有效 mask/玩家独立扫描抽成正式 recognition 模块，并保持旧 API 兼容；
2. 接入行级 OCR，输出字符置信度、白名单候选和列归属；
3. 加入道路 Chamfer 和构造 Top-3 混淆矩阵；
4. 加入连续帧稳定化与冲突拒识；
5. 做模板缓存、粗筛、并行和 P50/P95 性能回归；
6. 只有在盲测优于默认链路后，才切换正式链路。

## 9. 评测口径

必须同时报告：构造 Top-1/Top-3、构造混淆矩阵、节点 precision/recall/F1、构造正确条件下节点 F1、玩家位置准确率、行动力准确率、加工品准确率、移动事件准确率、单帧/稳定后拒识率、平均/P50/P95。未达到证据门槛的结果计为 `unknown`，不能计作正确。

