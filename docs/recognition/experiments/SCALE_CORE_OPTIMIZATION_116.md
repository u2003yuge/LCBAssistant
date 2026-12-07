# 任务116：跨分辨率与实托邦证据实验

## 约束与当前生产状态

识别输入只有截图像素、发布素材、构造目录与配置，不读取截图文件名、标注、历史结果或记忆库。评测器可以在推理返回后读取标签评分。ideal 已参与方法选择，不称为新的外部盲测；同一截图的增强版本也不是独立样本。

本轮不把“分辨率不同”误解成“网格使用固定像素间距”：原生产模块 `map_registration.py` 已从空节点模板/彩色连通域/圆形候选估计网格间距，用最小二乘拟合原点和方格间距；`frame_geometry.py` 先去除连续黑边，再等比缩放和补边，并保留可逆坐标矩阵。

剩余问题是后续局部评分仍包含固定像素范围，核心模板高通和边缘通道原先还可能从不同位置/尺度取最高分再合并。

## 已实现的可消融模块

### 1. 相对网格测量

`LCB_GRID_METRICS=relative` 以实际拟合间距相对101的比例调整节点搜索半径、内部/外环测量范围、道路宽度、容差、端点排除距离和采样步长。不同种子合批时保留各自的缩放参数，单独评分与批量评分测试必须一致。

默认保留 `legacy`。不能因为尺度归一化在形式上更合理就直接上线：Canny边缘宽度与图像采样、模糊、抗锯齿也有关，不是所有统计量都应线性随间距变化。实验观察到复杂构造回退，详见准确率记录。

### 2. 同位置多通道核心证据

`recognition/native/core_scale_evidence.py`：

1. 可选把过大的网格缩到64或80像素，不放大本已较小的网格。
2. 用显式仿射矩阵缩放图像，中心、搜索范围和返回框共用同一变换。
3. 使用 `weather_eye_main.png` 的Alpha形状和环带掩膜，排除中间普通节点图标。
4. 高通亮度和Canny各计算加权零均值NCC分数图。
5. 先在相同位置、相同尺度合并两张分数图，再取最大值；保留原独立极大值方式用于严格对照。
6. 复用发布模板的均值/能量/核，线程池可复用，但不缓存任何截图预测。
7. 所有节点竞争后输出Top候选、分差、状态和原输入坐标框。未通过确认条件返回ambiguous。

阈值沿用旧值，没有以调阈值代替算法验证。新增尺度会改变分数分布，因此即使Top-1提高，也不能假定确认准确率一定提高。保守补查只处理旧结果拒识的情况，不能覆盖旧confirmed。

### 3. 匹配分数图复用

同一帧、同一尺度在覆盖候选中心的区域一次性计算分数图，然后每个节点仅从分数图读取局部窗口。局部与全域匹配存在浮点舍入差异，测试要求分数近似等价、候选/位置一致。是否加速必须实际测量；稀疏网格可能因扫描了大量背景反而变慢。

生产适配入口 `node_attributes.recognize_core` 默认使用 `LCB_CORE_MATCHER=atlas`，设置reference可回退；atlas兼容版仍保留旧的独立高通/边缘极大值评分，以分离算法变化与计算复用的影响。若启用旧环带复核，走reference以保留原行为。

`LCB_CORE_SCALE_REVIEW=canonical80` 可对旧拒识执行多分辨率补查，默认off；此开关是实验，不把新候选覆盖旧confirmed。核心Top-3位置框保留原坐标，`scaleReview`保存补查证据。

### 4. 四节点方格上的边缘素材证据

`recognition/native/domain_tile_evidence.py` 使用14种 `area_tile` 的Alpha，而不是几乎全白的RGB。依据 `实托邦描述.md` 将素材对应到四角内外占用位，固定归一化方格大小，提取带方向符号的Sobel梯度相关。

素材搜索在相邻四节点形成的方格上，排除角上的节点与部分文字范围。对每个核心候选分别生成曼哈顿/欧氏、半径2/3的域假设，从边界方格累积相应方向素材得分。两种距离定义明确分开，不修改现有游戏规则。

这些分数未经确认校准，模块始终返回ambiguous，不输出已确认受影响节点。边界不可见、动画、道路、滤镜会干扰；不能把最优候选称为成功识别。普通核心和希望的沃土要分别统计。

请求参数 `diagnosticDomainTiles:true` 可以让实际识别接口额外返回 `domainTileEvidence` 和 `timings.domainTilesMs`。`affectedNodeHypothesis` 只是最佳边界假设推导出的槽位，不会写入 `areaEffect` 或追猎者状态。

## 可复现入口

在项目目录运行，使用现有桌面识别虚拟环境：

```text
desktop/bin/.build/venv/Scripts/python.exe tools/evaluate-grid-scale-116.py --output ../outputs/task116-grid-v2
desktop/bin/.build/venv/Scripts/python.exe tools/evaluate-scale-core-116.py --output ../outputs/task116-core-scale.json
desktop/bin/.build/venv/Scripts/python.exe tools/evaluate-scale-core-116.py --compact --tiles --visuals 12 --output ../outputs/task116-core-tiles.json
desktop/bin/.build/venv/Scripts/python.exe tools/benchmark-core-kernels-116.py
```

几何对照依次执行两种算法，避免同时运行大型评测导致计时竞争。核心多方案逐图重新计算，模板缓存允许但不复用历史预测；计时区分核心阶段和完整识别链路。

图示中的蓝框为实际Canny轮廓，黄/粉框为明确标注confirmed或ambiguous的核心候选。格子上的t编号是实验边缘素材候选，不是真值，也不是已确认边界。完整预测证据保存在每个文件夹的 `evidence.json`。

## 后续验证要求

- 不只统计总正确率，还统计普通/沃土的正确、错误接受、拒识和未确认Top-1。
- 几何回归包括普通、复杂、低清、黑边、遮挡，并记录逐图恢复与退化。
- 对影响域必须有域标签才能报告precision/recall/F1；仅有核心标签不能证明边界精度。
- 当前没有完整节点图标框和边界像素金标，不虚构框IoU、定位准确率或边界F1。
- 本轮所有方案的准确率与计时结果统一见 `ACCURACY_REPORT.md` 顶部，后续询问prompt见 `RECOGNITION_HANDOFF_PROMPT.md`。
