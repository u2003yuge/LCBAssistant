# 任务113：保持采样结果不变的构造计算优化

## 范围

本轮只优化构造阶段的计算排布，不修改识别阈值、候选尺度、网格拟合、道路采样密度、
节点词表、OCR或属性识别。保留原实现开关，以相同像素输入对照。
默认仍由本帧空节点/颜色锚点拟合网格起点和间距；没有恢复固定像素间距表。

## 两项修改

`recognition/native/canny_construction_recognizer.py`：

1. `grid_endpoints`缓存静态拓扑单位端点，数组只读，上限16种网格。
   缓存不含截图、拟合间距、答案或识别结果。
2. `registered_geometry`将原先`道路×沿线采样×法向偏移×XY`的四维运算拆成X/Y两组。
   保持浮点加法顺序、四舍五入、越界过滤和裁剪规则不变，减少中间数组的广播成本。
3. `seed_cell_features`将同形状的全部当前帧候选矩形合批，从同一积分特征图一次求值，
   然后按原候选和槽位顺序拆回。密度、色度、亮度、中心/外围对比度、可见性公式不变。
   道路张量仅在当前形状处理期间保留，不跨帧缓存；不是增加识别线程数量。

开关：`LCB_ROAD_GEOMETRY=split|reference`、`LCB_SEED_CELLS=batch|reference`。
默认分别为`split`、`batch`。这两项可独立消融，非法值报错。

## 为什么先优化这里

上轮补查OCR已降到普通组平均0.167ms，再优化其收益有限。
初始热测`3j_8`/`6a`构造阶段约97.27/92.40ms。当前每帧约44–48个候选几何，
逐候选重复构建道路坐标及分派节点积分归约，属于可消除的计算开销。
这些测量不含主OCR、解码、采集和渲染，不能作为整链路FPS。

## 验证

`tests/test_road_geometry.py`对每种目录网格生成80组非整数间距、非等轴尺度、部分出屏
候选，逐数组比较原实现和新实现的节点边界、道路XY坐标、有效掩码及法向偏移。
另测完全出屏/部分可见/正常网格的合批节点特征，要求字典结果严格相等。

`tools/profile-construction-stage.py`只把路径用来读取输入像素，楼层提示来自实际标题OCR。
`--compare`在预热后轮换三种模式顺序，每次重新计算本帧几何，并断言Top-3完整字典相同。
输出各次耗时、均值、P50/P95和函数分析；线程会使cProfile调用累计值不直观，性能结论
使用墙钟计时，不用线程函数的累计时间相加。

```powershell
desktop/bin/.build/venv/Scripts/python.exe tools/profile-construction-stage.py ../示例/3j_8.png ../示例/6a.png --compare --repeats 30 --output ../outputs/task113-construction-kernel-ablation.json
desktop/bin/.build/venv/Scripts/python.exe tools/run-robustness-suite.py --reviewed --input-mode source --tag task113-construction-batch
desktop/bin/.build/venv/Scripts/python.exe tools/summarize-robustness.py --tag task113-construction-batch
```

配对审计除节点逐槽位、构造首选、网格、歧义、BOSS、核心和预测数以外，新增
`top3Changes`，严格比较Top-3排序、子分数和margin，避免聚合正确率掩盖几何变化。
全量结果与耗时见`ACCURACY_REPORT.md`最新节，原始报告放外层`../outputs/`。

## 不解决的问题

这次不是新的语义算法，不能改善低清文字、实托邦核心或没有金标的hard节点。
仍需保持unknown/ambiguous，不因性能改进放宽接受条件。
六BOSS目录仍仅四类有真实评测标签；现有视频变化调度不等于完整识别15FPS。
同一视频内可复用静态几何和未变节点，但动态玩家/行动力须单独读取，切图和配准失败
必须重新识别；这种视频复用不能用在独立截图评测中。
