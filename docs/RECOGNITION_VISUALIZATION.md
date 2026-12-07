# 3j_8 识别可视化

本工具用于调查识别链路，不参与运行时识别，也不读取标注文件或历史结果。

## 生成

在 `LCB_Assistant` 目录执行：

```powershell
New-Item -ItemType Directory -Force ..\outputs | Out-Null
node tools/visualize-recognition-3j8.mjs ..\示例\3j_8.png ..\outputs\3j8-recognition.json
desktop/bin/.build/venv/Scripts/python.exe tools/render-recognition-visualizations.py ..\outputs\3j8-recognition.json ..\outputs
```

也可以直接执行单入口：

```powershell
powershell -ExecutionPolicy Bypass -File tools/visualize-3j8.ps1
```

输出文件位于外层 `outputs/`：

- `3j8-maa-ocr-overlay.png`：原图叠加固定网格、节点 ROI、楼层/行动力/节点标签 OCR 区域与识别文字。空 OCR 结果也保留，便于区分漏检和误检。
- `3j8-orb-node-graph.png`：`3j_8` 地图 ROI 与 `assets/nodes/node_color` 中每一张 PNG 的 ORB 一对一比较总览；每格显示模板、场景/模板关键点数、Lowe ratio 后的匹配数、RANSAC 内点数和内点比例。
- `3j8-orb-keypoints.png`：单独显示 3j_8 地图 ROI 中检测到的全部 ORB 关键点。
- `3j8-orb-node-color-keypoints.png`：单独显示 `node_color` 每张模板在最佳尺度下检测到的全部 ORB 关键点；不叠加匹配线，避免缩略图或连线遮挡模板特征。
- `orb-node-color/`：每个节点素材一张 side-by-side 对比图，左侧是 3j_8 地图 ROI，右侧是该节点模板。青色/红色点是两侧关键点；洋红色线是互相最近的原始 BF 交叉检查匹配，黄色线是 Lowe ratio 候选，绿色线只连接 RANSAC 保留的几何内点。
- `3j8-orb-node-color-results.json`：上述 30 张模板逐一比较的机器可读结果。

当前 3j_8 诊断结果包含 1800 个地图 ROI 关键点；这不是按节点位置筛选的结果，而是对整块地图 ROI 直接调用 `ORB.detectAndCompute` 后得到的真实结果。每个模板会在 0.22--1.00 的 8 个缩放比例下比较，并在 JSON 的 `scaleStats` 中记录每个尺度的关键点数。抽查 `icon_incident.png`：模板最佳尺度有 706 个关键点，原始交叉检查 232 条，GMS 网格一致匹配 4 条，ratio 候选 7 条，RANSAC 内点 5 条（内点比例 0.71）。GMS 当前为不依赖 opencv-contrib 的 20×20 固定网格核心实现，蓝色线只表示局部运动统计一致，不代表语义识别成功。

“关键点很多”不等于“能互相匹配”：ORB 描述子是局部灰度二进制测试，要求局部邻域纹理、尺度和采样位置相近；模板被透明区域裁剪/缩放后，游戏中的图标又与动态背景合成，重复节点纹理还会产生错误近邻。因而原始洋红色线不能当作识别结论，GMS 蓝线和绿色 RANSAC 内点都只能作为候选验证证据。
- `3j8-recognition.json`：完整机器可读证据，包括构造候选、固定网格节点、OCR 结果、ORB 匹配和耗时。

脚本分别复用当前 `blackflow-recognizer.mjs`、`opencv_orb_matcher.py` 和 `paddleocr_recognizer.py`；ORB 对比阶段由 `tools/render-orb-node-color-pairs.py` 独立执行，直接读取节点素材像素，不读取样本标注。可替换输入截图路径来调查其它样本，但不要把样本标注传入识别器。

## 传统预处理对比（迭代 91）

新增 `tools/visualize-image-preprocessing.py`，对归一化后的 `3j_8` 生成灰度、CLAHE、光照校正、Sobel 幅值/方向、Canny、Laplacian、blackhat/tophat、局部背景差分、DoG、局部自适应阈值、HSV 饱和度/明度和 LAB 色度等 17 种视图。

```powershell
desktop/bin/.build/venv/Scripts/python.exe tools/visualize-image-preprocessing.py ..\示例\3j_8.png --output ..\outputs
```

主要输出：

- `3j8-preprocess-montage.png`：所有处理结果缩略图总览；
- `3j8-preprocess-sobel_magnitude.png`：节点轮廓和道路梯度；
- `3j8-preprocess-canny.png`：二值边缘；
- `3j8-preprocess-local_background_difference.png`：去除大尺度背景后的局部亮结构；
- `3j8-preprocess-illumination_corrected.png`：除以高斯背景后的亮度归一化；
- `3j8-preprocess-clahe.png`：局部对比度增强。

这些图仅用于判断哪些通道适合后续粗筛或道路检测，不代表已提升节点语义准确率，也没有接入正式识别链路。

## 单节点 Canny 可视化（迭代 98）

新增 `tools/visualize-node-canny.py`，对固定网格中的每个节点独立裁剪后执行 `GaussianBlur(3x3) + Canny(45,125)`。节点集合直接读取 `config/map-constructions.json` 的 `3j` 有效单元，不读取图片文件名、同名标注或历史结果，因此本次 `3j_8` 输出严格覆盖配置中的 31 个节点。

```powershell
desktop/bin/.build/venv/Scripts/python.exe tools/visualize-node-canny.py ..\示例\3j_8.png --construction 3j --output ..\outputs
```

输出：

- `../outputs/3j8-node-canny-overview.png`：原图上的 31 个绿色固定 ROI，红色像素为各 ROI 独立 Canny 边缘；
- `../outputs/3j8-node-canny-contact-sheet.png`：每个节点的原始裁剪与 Canny 二值图对照；
- `../outputs/3j8-node-canny-map-only.png`：地图 ROI 的整图 Canny 参考；
- `../outputs/3j8-node-canny.json`：算法、节点坐标、裁剪框和边缘像素数。

`3j_8` 实测 31 个 ROI，边缘像素数范围 101--1073，均值 522.52，中位数 578。可视检查表明 Canny 能突出节点图标外轮廓，但会保留节点文字、发光底座和少量道路边缘；因此它应继续用于节点存在性、占用和道路几何证据，语义仍需颜色/模板/OCR 联合判断。

## node_color 素材 Canny（迭代 99）

新增 `tools/visualize-node-color-canny.py`，对 `assets/nodes/node_color/` 的 30 张透明 PNG 素材逐张执行 Canny。处理前按 Alpha 可见区域裁剪，并将完全透明像素的隐藏 RGB 清零，避免透明 PNG 中不可见颜色产生虚假边缘。输出同时区分可见 RGB 内容边缘和 Alpha 外轮廓：

```powershell
desktop/bin/.build/venv/Scripts/python.exe tools/visualize-node-color-canny.py
```

- `../outputs/node-color-canny-overview.png`：原素材、可见 RGB Canny、Alpha 轮廓三列对照；
- `../outputs/node-color-canny-only.png`：放大的可见 RGB Canny 总览；
- `../outputs/node-color-canny-results.json`：各素材尺寸、Alpha 裁剪框和边缘像素统计。

30 张素材的可见 RGB 边缘为 362--4062 像素，均值 2478；Alpha 轮廓为 139--2117 像素，均值 742.9。可视结果表明多数语义图案在 Canny 后仍有明显差异，但公共圆形底座在多个素材中高度相似。后续若将其用于语义匹配，应分别计算中心内容和外圈分数，并降低外圈权重，而不是直接比较整张二值边缘图。

## Canny 节点候选调查

新增 `tools/visualize-canny-node-candidates.py`，在地图 ROI 内执行 Canny、水平/垂直道路 Hough 线抑制、形态学闭运算和连通域分析，输出：

- `3j8-canny-map-roi.png`：仅地图区域的边缘；
- `3j8-canny-line-mask.png`：被识别为道路的线段掩膜；
- `3j8-canny-without-roads.png`：去除道路后的边缘；
- `3j8-canny-node-components.png`：候选连通域框；
- `3j8-canny-node-candidates.json`：候选框位置和面积。

当前 `3j_8` 产生 63 个候选连通域，说明 Canny 能有效保留节点轮廓，但文字、节点边缘和残余道路仍会拆成多个组件。因此正式接入时必须使用固定网格附近的合并/吸附，而不能把每个连通域直接当作一个节点。

## Canny 模板与 Canny-ORB 语义实验

`tools/evaluate-canny-orb-node-matching.py` 将固定格 ROI 和 `node_color` 模板同时变换为 Canny 图，并分别执行边缘 NCC、边缘 ORB 和融合评分。`3j_8` 的 31 个节点上，Top-1 为 3/31（9.68%），Top-3 为 5/31（16.13%），耗时约 596ms；边缘 ORB 没有形成有效 Lowe ratio 匹配或 RANSAC 内点。

输出为 `3j8-canny-orb-node-overlay.png` 和 `3j8-canny-orb-node-results.json`。该结果证明 Canny 的“看起来干净”主要有利于定位和几何，而不是语义分类：二值化同时删除了颜色和大部分内部纹理，所以不能单独替代原图模板/OCR。

## Canny 道路连接调查

新增 `tools/visualize-canny-road-connections.py`。它使用构造目录中的固定网格和道路边集合，逐条检查相邻节点中心之间的 Canny 边缘支持率与距离变换邻近度，并将结果叠加到地图上：

- 绿色：目录中存在且 Canny 检出的道路；
- 红色：目录中存在但 Canny 证据不足的道路；
- 橙色：Canny 认为存在、但目录中没有的额外连接；
- 灰色：候选相邻节点对但证据不足。

`3j_8` 可视化位于 `../outputs/3j_8-canny-road-connections.png`。以阈值 0.34 统计，33 条目录道路中检出 27 条，另有 5 条额外连接；召回约 81.8%，额外连接率约 11.1%。这说明 Canny 对道路辅助判断很有价值，但仍会受节点发光、文字和相邻线段影响，暂不宜单独决定构造。

`tools/evaluate-canny-construction-ranking.py` 进一步把道路证据用于全构造排序：对每张示例图枚举全部构造并输出 Top-3。修正 MAA 绝对种子与局部地图 ROI 坐标转换后，5 张有标注示例的构造 Top-1=60.00%、Top-3=80.00%；2b_1/4a_9 仍分别在 2a/4g 相似构造间混淆。该实验平均约 4.82 秒/图，仅用于离线验证。

## 2026-09-05 · 节点模板填充与 OCR 对齐实验

运行：

```powershell
desktop/bin/.build/venv/Scripts/python.exe tools/evaluate-filled-node-ocr-experiment.py ../示例 --output ../outputs
```

输出：

- `../outputs/filled-node-color-templates.png`：每种 `node_color` 左侧为外围颜色填充，右侧为同位置中文合成文字；用于直观看透明区填充和字体/位置假设。
- `../outputs/3j8-maa-all-text-ocr.png`：MAA 风格 DB 检测框及 PaddleOCR 原始识别文字，覆盖地图行、顶部和底部 HUD。
- `../outputs/3j8-node-ocr-variants.png`：31 个固定网格节点的真实小框，以及标题栏校正后的 Canny 小框、高分辨率 Canny、MAA 行级 OCR、两票融合四路结果。
- `../outputs/3j8-node-ocr-fusion-vs-annotation.png`：融合结果与 Markdown 标注逐格比对；红框表示与标注不一致，不等于与截图像素不一致。
- `../outputs/filled-node-ocr-experiment-results.json`：逐节点 raw text、词表解析、置信度、接受状态、各方法耗时和汇总指标。

观察结论：节点文字在固定网格和标题栏校正后非常清晰，Canny 在这里的价值是收紧文字裁剪边界，而不是将二值边缘图直接交给 OCR。`node-canny-binary` 只有 33.55%，标题栏校正后的“用 Canny 找边界、仍识别原彩色裁片”达到 93.42%。
