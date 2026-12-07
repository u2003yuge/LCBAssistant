# 当前识别流程与调查产物（迭代 103）

## 运行入口

```text
desktop/bin/.build/venv/Scripts/python.exe tools/visualize-all-recognition.py ../示例 ../outputs/recognition-batch
```

脚本遍历示例目录中的 PNG/JPG，以原始像素调用 `recognition/native/paddleocr_recognizer.py`
的 `process()`。文件名、同名标注、localStorage 和历史结果只在输出命名阶段出现，不参与推理。

## 识别流水线

1. 输入归一化到 1280×720，消除窗口边框、缩放和纵横比差异。
2. 用固定楼层网格、Canny 边缘、亮像素/低色度证据和道路几何排名构造，保留 Top-3、子分数、
   margin 与 `ambiguous`。
3. 为每个有效网格单元截取文字带，Canny 只用于 tightBounds，原始彩色小框保持抗锯齿笔画。
4. 常驻 MAA PaddleOCR recognition ONNX 批量前向，使用 greedy CTC 与受控中文词表融合；
   低置信、低 margin、后缀歧义才进入高分辨率/归一化回退。
5. 空节点由像素预筛，普通节点语义只来自当前帧文字与显式词表；冲突时返回 `unknown` 或
   `ambiguous`，不读取样本记忆。
6. 行动力使用独立数字 ROI；玩家模板扫描独立于节点语义并吸附最近固定网格。
7. 在 OCR 结果之后执行实托邦核心检测：只考虑文本为“紧急作战”的候选，测量图标外围环的
   红色像素、Canny 边缘密度和高亮像素。联合分数达到 0.125 才输出
   `areaEffect={type:"realtopia-core",name:"实托邦核心",nodeId,...}`，否则为 `null`。

## 3j_8 核心判定

修正后的 3j_8 在第 4 行第 3 列存在删除/交叉特效。当前像素证据输出：

```json
{"type":"realtopia-core","name":"实托邦核心","nodeId":"node:r4c3","score":0.1682}
```

5e 的普通紧急作战节点红色但缺少高密度交叉边缘，联合分数低于门槛，因此返回 `null`。

## 输出文件

- `outputs/recognition-batch/recognition-visualizations/`：每张图的归一化可视化，绿色框为接受的
  节点，橙色框为未接受/待确认节点，红色圆叉为实托邦核心。
- `outputs/recognition-batch/recognition-reports/`：每张图的构造 Top-3、网格节点表、核心
  证据和 sidecar 阶段耗时；另含从左到右、从上到下的逐行节点稿，核心用删除线标记。
  这些均为算法预测，未经人工核对不得作为评测真值。
- `outputs/recognition-batch/recognized-images/`：`<构造>__<原文件名>` 的非破坏性副本。
- `outputs/recognition-batch/recognition-batch-summary.json`：批量索引，可供人工抽查脚本读取。

## 性能解释

本轮最后一次批处理单图 sidecar 为 153.61--606.41ms，平均 274.44ms、P50 251.35ms；
该测量包含首次模型初始化，不包含 Electron 截图、IPC 和 renderer。此前单图热态约 120--180ms 的基准仍是
实时性能参考。可视化脚本用于人工调查，不应将输出文件名或报告回灌到运行时识别。
