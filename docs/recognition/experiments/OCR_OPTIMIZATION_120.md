# OCR 与实时识别优化说明（迭代 120）

## 目标

黑流树海的截图不是开放场景检测任务：楼层地图有有限构造、节点落在固定网格、节点文字
使用受控中文词表，且游戏截图可能有亮度、缩放、粒子、发光底座与半透明 UI。当前实现把
这些先验用于减少搜索和 OCR 次数，但不读取样本文件名、同名 Markdown、标注答案、历史结果、
localStorage 或记忆库。

目标分成两条不能混淆的性能路径：

| 路径 | 工作 | 验收目标 |
| --- | --- | --- |
| 全量变化帧 | 地图构造、所有有效节点、行动力、玩家扫描 | 尽量低于 200ms，不能把缓存吞吐当成它 |
| 监控稳态/局部变化 | 签名比对、缓存复用、只重识别变化文字带 | 尽可能稳定达到 15FPS |

## 当前算法

```text
截图像素
  -> 标题栏/16:9 归一化到 1280x720
  -> 一次 Canny、距离变换、HSV/Lab 特征
  -> 固定网格占用 + 道路 Chamfer 证据，构造 Top-3/margin/ambiguous
  -> Top-1 有效网格的 92x36 节点文字带
  -> 自适应 Canny + 亮色/低饱和像素：空节点预筛与 tightBounds
  -> 保留 tightBounds 内原始 BGR 像素，不把二值 Canny 图交给 OCR
  -> 常驻 MAA PaddleOCR recognition ONNX：N x 3 x 48 x 96 固定批次
  -> CTC blank=0 + 受控中文词表 + 编辑相似度/最长公共片段/Top-2 margin
  -> 仅不确定节点：高分辨率、归一化或宽上下文回退
  -> 独立 cursor/current_marker 模板扫描并吸附最近网格
  -> 连续帧签名缓存、changedNodeIds 增量 OCR、观察稳定器
```

### 为什么 OCR 输入仍保留彩色像素

Canny 对地图背景、发光外圈和道路的抑制效果很好，但中文字形包含抗锯齿灰阶。直接把
二值边缘送入 MAA/PaddleOCR 会损失笔画和模型训练分布。故 Canny 的职责只是找出文字的紧框
与判断“有没有文字”；模型仍读取原始 BGR 彩色裁片，经 RGB 归一化进入 CTC。

### 识别结果的安全边界

`resolve_node_text` 只允许显式词表中的节点名。exact 命中最强；非 exact 文本必须有足够
相似度、Top-2 分差及公共字串覆盖。文本不存在、词表冲突或多视图证据不够时输出
`未知节点` / `conflicting-ambiguous`，不得把 Top-1 当作已确认。玩家 marker 与普通节点
语义使用不同的模板扫描入口，不能互相竞争。

## 本轮优化：回退预算而非放宽判定

此前只要 primary CTC 置信度低于 0.80，节点就会进入第二阶段，即使它已被受控词表充分确认。
迭代 120 将默认 `LCB_OCR_FALLBACK_CONFIDENCE` 设为 0.65。以下条件保持强制回退：

- primary 未接受或输出 `未知节点`；
- Top-2 margin 小于 0.10；
- “作战”可能是“紧急作战”的后缀，且 Canny 横向跨度显示文字较长；
- 主/回退视图有难以解释的冲突。

因此变化只减少重复模型调用。`nodeDecisionCounts` 在每个响应里返回 primary、fallback、
conflict、空节点预筛各有多少项，用于在独立数据上审查这项优化是否把困难样本漏掉。
计数从当前帧的像素推理结果产生，不写回缓存，也不会影响下一帧。

## 已验证数据与限制

统一原生评测命令：

```powershell
desktop/bin/.build/venv/Scripts/python.exe tools/evaluate-unified-native-recognition.py ../示例 --runs 20 --normalized-input --with-action
```

11 张参与开发的截图、20 轮，共 220 帧、3040 节点、80 次行动力：

| 指标 | 数值 |
| --- | ---: |
| 构造 Top-1 / Top-3 | 100% / 100% |
| 节点 precision / recall / F1 | 100% / 100% / 100% |
| 行动力 | 100%（80/80） |
| 全量原生平均 / P50 / P95 | 104.84 / 109.65 / 135.36ms |
| 构造平均 / P95 | 21.09 / 23.04ms |
| 节点 OCR 平均 / P95 | 67.59 / 97.00ms |
| PNG 解码平均 / P95 | 16.03 / 17.99ms |

静态缓存的 10 次复测为平均/P50/P95 `27.14/27.05/31.25ms`，理论 36.85FPS。全量刷新
约 104.84ms 平均，约 9.5FPS。上述是已参与开发的回归样本，不是独立盲测，也不包括
Electron 的真实窗口截取、IPC 与渲染；不能以此宣称未知截图 100% 或桌面端 15FPS。

## 并行与 GPU 结论

- ONNX Runtime 以一个常驻 Session、8 个 intra-op 线程运行主 batch。多个 OCR sidecar 或
  同时跑多组 ONNX 基准会导致 CPU 争用，P95 可恶化到数百毫秒，不能作为生产并行方案。
- OpenCV 固定为 4 线程；小 ROI 的 Python 线程池默认 1 worker，因为任务过小、复制与调度
  开销大于收益。
- 固定 96px 宽度 batch 是当前最优稳定形状。动态宽度分桶会多次 `Session.run`，实测没有
  降低平均或 P95；72px、64px 会降低节点准确率。
- 当前环境的 ONNX Runtime 仅有 `CPUExecutionProvider` 与不执行本地计算的 Azure provider；
  无 CUDA/DirectML。GPU 尚未被安装、测量或打包验证，不能计入性能成果。

## 下一步的正确优化顺序

1. 收集并冻结未参与调参的新截图及真值，按节点、构造、行动力、玩家、加工品分别统计；
2. 从 `nodeDecisionCounts` 和低 margin 原文筛选真正困难的字符，而不是继续盲调阈值；
3. 对候选替代中文 OCR 或静态 INT8/QDQ 做 A/B：保留 MAA 模型回退，同时报告准确率、拒识、
   P50、P95；
4. 在真实 Electron 目标窗口采集至少 300 帧，分段记录 capture、encode、native、IPC/decode、
   renderer、total；
5. 只有独立准确率不下降、且尾延迟改善时，才将新路径设为默认。

## 文件职责

- `recognition/native/paddleocr_recognizer.py`：OCR、词表融合、回退、缓存与玩家扫描；
- `recognition/native/canny_construction_recognizer.py`：固定网格、道路、构造 Top-3；
- `tools/evaluate-unified-native-recognition.py`：统一像素推理后的真值统计；
- `tools/evaluate-static-monitor-cache.py`：静态缓存与局部变化性能；
- `docs/ACCURACY_REPORT.md`：历次实际指标；
- `docs/RECOGNITION_HANDOFF_PROMPT.md`：后续协作的可复制任务上下文。
