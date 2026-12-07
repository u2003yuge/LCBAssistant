# 固定网格快速节点 OCR 架构

本文描述迭代 104 后实际接入桌面应用和盲测器的节点语义链路。目标是在不读取样本文件名、同名 Markdown、localStorage、历史预测或记忆库的前提下，从已确定构造的固定网格读取节点下方中文名称。

## 1. 结论与边界

当前最佳生产路径是：

```text
统一 1280x720 画面
  -> 按构造固定网格生成 92x36 文字带
  -> 廉价文字存在性预筛
  -> Canny 只定位文字边界，保留原彩色像素
  -> 全部候选组成一个 96px 宽 PaddleOCR recognition batch
  -> 中文受控词表解析、Top-2 margin
  -> 只对拒识项组成 white-tight 回退 batch
  -> exact / lexical / empty / unknown 决策与诊断
```

5 张开发标注图共有 152 个固定网格节点。当前固定 batch shape 复测 3 轮共 456 个节点：主路/级联均 453/456（99.34%），OCR 阶段平均/P50/P95 为 95.39/96.40/117.82ms，包含图片读取、标题栏校正、缩放和裁框后节点阶段为 143.78/142.80/189.13ms。较早的 760/760 结果属于旧动态 shape 配置，保留在历史记录中，不作为本轮基线。该指标仍是“构造已正确”的节点 OCR 条件指标，不代表完整端到端均为 100%。

统一 native 链路先以 Canny/Chamfer 道路和固定网格占用选择构造，再自动生成 OCR 网格。11 张图中 5 张有节点真值，5 轮结果为：构造 80%，节点 precision/recall/F1=87.66%/88.82%/88.24%，整图节点全对 80%，构造正确条件下节点 F1=100%，行动力 100%。最终串行复测按桌面实际的 1280x720 输入，同一请求平均/P50/P95=135.54/132.84/162.75ms；较早一轮 119.83/119.32/138.16ms 仅作为历史对照。

唯一监督构造错误为 `3f -> 3e`；正确构造位于 Top-2，margin 仅 0.012，结果会保留 ambiguous。剩余端到端节点误差来自该构造错选，而不是该构造内部的 OCR 分类。

## 2. 为什么 Canny 小框有效

节点图标本身共享发光底座、透明外圈和动画干扰，图形模板很容易匹配到公共结构。节点下方中文名称则具有三项稳定先验：

- 位置固定在网格中心下方约 15--51px；
- 没有旋转，缩放在画面归一化后基本固定；
- 类别属于 `config/node-recognition.json` 的小型受控词表。

Canny 不直接作为 OCR 输入，也不负责识别汉字。实现先在 92x36 原始彩色文字带上执行 `GaussianBlur(3x3) + Canny(50,150)`，将相邻边缘用 3x2 核连接，再用连通域求紧致外接框。最后送给 PaddleOCR 的仍是外接框中的原彩色像素，因此既减少背景，又保留模型训练时需要的灰度、抗锯齿和笔画信息。直接送 Canny 二值图的消融只有 32.24%，不应使用。

## 3. 文字存在性预筛

每个文字带先计算四个廉价特征：

| 特征 | 含义 | 保守下限 |
| --- | --- | ---: |
| `edgePixels` | Canny 非零像素数 | 100 |
| `whitePixels` | 灰度 >105 且 HSV 饱和度 <170 | 15 |
| `componentCount` | 合法连接域数量 | 1 |
| `horizontalSpan` | 合法连接域水平跨度 | 20px |

四项全部达到下限才进入 OCR；任一项不足则判为明显空白。5 张图上，该规则没有漏掉 96 个非空节点，并跳过 56 个空节点中的 52 个。阈值来自当前开发集的保守下界，新增捕获分辨率、UI 缩放或强粒子样本后必须重新测非空 recall，不能只追求跳过率。

预筛前 8 线程热态完整节点阶段平均约 103.57ms；预筛后为 73.87ms。OCR 推理从 64.85ms 降至 38.27ms。

## 4. 批量 recognition

旧实现对每个节点独立调用一次 ONNX Session，线程共享 Session 会产生锁争用和秒级尾延迟。新实现将一帧所有非空候选组成单个 NCHW batch：

```python
tensors = [resize_and_normalize(crop, height=48, max_width=96) for crop in crops]
batch = np.zeros((len(crops), 3, 48, max_width), np.float32)
for index, tensor in enumerate(tensors):
    batch[index, :, :, :tensor.shape[2]] = tensor
logits = rec_session.run(None, {input_name: batch})[0]
results = [ctc_greedy_decode(item) for item in logits]
```

填充值必须为 0，即归一化空间中的中性灰；使用 -1 会在短文本右侧制造黑色条带并诱发标点类别。CTC 的类别 0 是 blank，`keys.txt` 第 N 行对应模型类别 N+1。

最大宽度 96 是准确率与速度的边界。宽度消融：

| 最大宽度 | 级联准确率 | 平均总耗时 | P95 总耗时 |
| ---: | ---: | ---: | ---: |
| 96 | 100.00% | 约 74ms | 约 85ms |
| 80 | 87.50% | 约 146ms | 约 261ms |
| 72 | 77.63% | 约 122ms | 约 165ms |
| 64 | 69.74% | 约 115ms | 约 174ms |

窄于 96 会挤压四至六字节点名称，不仅准确率下降，还会增加拒识回退，因此总耗时不一定降低。

## 5. 受控词表与歧义回退

CTC 原文先去除非中英文数字字符，再与运行时显式传入的节点词表比较：

- 原文完整等于词表项：直接接受；
- 否则计算 Levenshtein 相似度、最长公共连续子串和 Top-2 margin；
- 非完整候选要求相似度至少 0.72 且 margin 至少 0.12；
- 主路拒识时才执行 `white-tight`：用低饱和亮字 mask 求另一组紧框，再批量识别；
- 两路都无中文字符时才判空；
- 仍冲突则保留 `未知节点`，不得强制 Top-1。

当前 152 个节点中主路为 149/152，只有 3 个进入回退：两个“紧急作战”由白字紧框完整命中，一个空节点由双路无中文共识确认。级联最终为 152/152。

每个结果保留 `rawText`、`prediction`、`nearest`、`runnerUp`、`similarity`、`margin`、`confidence`、`decision`、`primary`、`fallback` 和文字存在性特征，便于复核。

## 6. 坐标与编码闭环

应用、评测器和 sidecar 必须共享同一坐标空间。节点网格坐标以 1280x720 为准；不能用这些坐标直接裁 1924x1127 或 2052x1127 原图。

桌面应用复用浏览器已经归一化的 1280x720 PNG，减少 2K/4K 原图传输。其它调用方可设置 `normalizeFrame: true`，由 OpenCV sidecar 执行：亮色中性标题栏检测、16:9 裁切和 `INTER_AREA` 缩放。这样避免 Node 测试 Canvas 的最近邻缩放破坏细小汉字。

Windows 重定向管道必须显式使用 UTF-8。Python 入口调用 `sys.stdin/stdout.reconfigure(encoding="utf-8")`，Electron/Node 启动环境同时设置 `PYTHONUTF8=1` 和 `PYTHONIOENCODING=utf-8`。此前 OCR 已读出正确中文，但管道产生替换字符，导致词表相似度变为 0。

## 7. CPU、并行和 GPU

ONNX Runtime 使用图优化、顺序执行、单个持久 Session、1 个 inter-op 线程。预筛后的 5x 全量消融：

| CPU intra-op | 平均总耗时 | P50 | P95 |
| ---: | ---: | ---: | ---: |
| 4 | 85.24ms | 88.13ms | 101.12ms |
| 6 | 79.08ms | 84.32ms | 91.65ms |
| 8 | 73.87ms | 75.96ms | 85.48ms |
| 12 | 79.36ms | 78.80ms | 102.68ms |
| 16 | 86.57ms | 80.84ms | 87.23ms |

默认选 8 线程，可用 `LCB_OCR_THREADS` 覆盖。不要为每个 ROI 启动线程或并发调用同一 Session；并行应该发生在模型内部，应用层只组织 batch。

当前正式环境 `onnxruntime 1.29.0` 只有 CPU/Azure provider。隔离安装 `onnxruntime-directml 1.24.4` 后，DirectML 仍为 760/760，但平均/P50/P95 总耗时为 91.78/78.80/110.70ms，慢于 CPU；首次图编译还会超过 1s。RTX 4070 并不意味着这个小批次短文本任务一定受益，当前不把 DirectML 加入默认依赖。CUDA provider 尚未安装和验证，未来只能作为可选后端，CPU 必须保持可用。

迭代 104 的持续负载消融发现，目标机器默认 24 OpenCV 线程与 8 ONNX 线程会在连续全图重识别时产生降频/资源争用：首轮约 130ms，后续全图请求显著变慢。默认值因此改为 `LCB_CV_THREADS=4`、`LCB_OCR_THREADS=4`，仍允许部署者覆盖。最终 5 轮、55 帧统一请求重测为平均/P50/P95=288.44/302.98/376.23ms；它只用于状态变化帧，不是 15FPS 路径。

## 8. 15FPS 的正确实现方式

严格 15FPS 是每帧 66.7ms。当前 OCR 推理 P95 已低于该值，但包含画面解码和归一化的独立节点阶段 P50 约 76ms。监控不应每帧重复读取静态地图文本：

1. 每帧只计算廉价地图 ROI 缩略图差分和玩家 marker；
2. 节点文字带差分未超过阈值时复用上次节点语义；
3. 地图切层、构造变化、节点文字带变化或人工强制刷新时才运行完整节点 batch；
4. 只对变化的文字 ROI 组成增量 batch；
5. 连续帧稳定器确认后再驱动追猎状态机。

迭代 104 已把该设计接入原生 sidecar 和桌面自动监控。缓存键以窗口来源隔离，最多连续复用 30 帧，并同时比较：128x64 模糊地图灰度、其 Canny 边图、当前构造的全部节点文字带、行动力固定 ROI。地图/文字发生变化会重新构造排序和 OCR；行动力 ROI 单独变化时只重新读取行动力并触发玩家 marker 扫描；三者均未变化时复用最后一帧已经确认的玩家位置，诊断明确标为 `static-monitor-cache`，不是新的视觉结论。

静态相同帧的 11 张图 × 10 次最终实测中，节点结果逐项完全一致、缓存命中率 100%。在每个缓存监控帧都重新扫描玩家 marker 的正确性版本中，OCR sidecar 与玩家快路径合计平均/P50/P95=61.44/61.17/70.77ms，即理论 16.28FPS；该数字不含 Electron `desktopCapturer` 截图和浏览器绘制。地图静态不再复用旧玩家位置。 

## 9. 构造与节点统一请求

`recognition/native/canny_construction_recognizer.py` 对每张 1280x720 画面只预计算一次地图 ROI 的 Canny、距离变换、HSV/LAB 特征；随后复用所有网格形状的节点中心和相邻边缓存，对目录中的构造计算节点占用分离度、道路/非道路分离度及预期道路存在率。输出包含 Top-3、各子分数、margin 和 ambiguous。

`autoNodeSemantics: true` 时，sidecar 使用 Top-1 构造的固定网格在同一已解码图片上立即生成文字 ROI，执行空白预筛和节点 batch；行动力增强版本也组成单独 batch，不再逐版本调用 ONNX。该请求不读取样本身份。

55 帧热态统一实测：不含行动力时平均/P50/P95=108.96/106.13/128.34ms；包含应用实际行动力 ROI 后为 119.83/119.32/138.16ms。完整链路已稳定低于 200ms，但尚未达到每帧 66.7ms。

## 10. 文件与接口

- `recognition/native/paddleocr_recognizer.py`：归一化、批量预处理、文字存在性预筛、CTC、词表解析和歧义回退。
- `recognition/native/canny_construction_recognizer.py`：Canny/Chamfer 道路、节点占用与构造 Top-3。
- `app.js`：按视觉构造生成固定网格文字 ROI，并把 accepted 语义重新送入主识别器。
- `desktop/main.cjs`：持久 sidecar 与 UTF-8 JSON Lines。开发环境运行当前源码，打包环境运行随包二进制。
- `tools/evaluate-fast-node-ocr.py`：构造正确条件下的快速节点阶段准确率和热态时延评测。
- `tools/evaluate-node-ink-prefilter.py`：空白预筛特征消融。
- `tools/evaluate-node-resampling-ablation.py`：0.75x--1.5x 额外采样的否定性消融。
- `tools/evaluate-unified-native-recognition.py`：单次 native 请求的构造、节点、行动力和热态时延评测。
- `tools/evaluate-static-monitor-cache.py`：测量静态复用命中率、语义一致性、稳定帧吞吐和状态变化时的玩家扫描成本。
- `tools/evaluate-fast-player-grid.py`：单独评估固定网格 `current_marker` 快路径；标注只在预测完成后评分。
- `tools/run-blind-eval-node.mjs`：视觉构造驱动的端到端评测；标注只在推理后读取。
- `tests/test_paddleocr_ctc.py`：CTC、padding、词表、归一化和预筛回归测试。

复现命令：

```powershell
desktop/bin/.build/venv/Scripts/python.exe tools/evaluate-fast-node-ocr.py ../示例 --runs 5
desktop/bin/.build/venv/Scripts/python.exe tools/evaluate-node-ink-prefilter.py
desktop/bin/.build/venv/Scripts/python.exe tools/evaluate-node-resampling-ablation.py ../示例
desktop/bin/.build/venv/Scripts/python.exe tools/evaluate-unified-native-recognition.py ../示例 --runs 5 --normalized-input --with-action
node tools/run-blind-eval-node.mjs ../示例 --maa-ocr --summary
node tools/run-blind-eval-node.mjs ../示例 --maa-native --maa-ocr --native-threshold=.58 --summary
npm test
desktop/bin/.build/venv/Scripts/python.exe tests/test_paddleocr_ctc.py
```

评测器通过图片文件名定位测试文件并在推理后查找同名标注，但图片文件名和 Markdown 内容不会发送给识别器。`evaluate-fast-node-ocr.py` 明确使用真值构造生成网格，因此只能报告条件指标；`run-blind-eval-node.mjs` 使用视觉预测构造，才能报告端到端指标。

## 12. Windows 打包闭环

OCR sidecar 使用 PyInstaller onedir，模型由 Electron `extraResources` 分发。当前稳定组合为 PyInstaller 6.22.2 + ONNX Runtime 1.29.0。不要恢复 `--collect-all onnxruntime`：官方 hook 已收集运行时需要的 capi 文件，过度收集会引入无关模块和 DLL 覆盖风险。frozen 入口只注册 `_internal/onnxruntime/capi`，构建脚本再用 Windows `System32` 的 MSVC/UCRT runtime 覆盖旧 Anaconda 副本。`tools/verify_paddleocr_sidecar.py` 是真实像素冒烟测试，要求 `3j`、31 个节点、31 个 accepted 和中文输出；它不是样本记忆，也不会把标注送入推理。

## 13. 当前限制与下一步

当前已超过 60%目标和 `<200ms`目标，但构造 Top-1 仍为 80%，`3e/3f` 的拓扑差异、玩家 marker 独立定位（60%）和严格 15FPS（66.7ms）仍未解决。下一步应实现静态地图签名、变化文字 ROI 增量 batch、玩家 marker 快路径和道路端点/断点子分数；不要通过继续缩小文字 batch 宽度换取速度，因为 96px 是当前准确率边界。
