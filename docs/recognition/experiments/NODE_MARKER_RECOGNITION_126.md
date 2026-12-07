# 节点标记识别（任务 126）

## 目的

节点标记位于节点中心的右上方。本版本将 `D:\mrfz\素材\节点标记` 中的素材复制为英文资源，并接入 native OCR sidecar 与网页渲染链路。标记检测独立于普通节点语义，不会把标记模板参与节点类型竞争。

资源目录：`assets/recognition/node_markers/`。当前包含 `rogue_6_bubble_01` 至 `rogue_6_bubble_07`。`rogue_6_bubble_02.png` 与 `rogue_6_bubble_03.png` 二进制完全相同，因此像素识别只能返回二者的候选集合，不能诚实地区分其语义。

## 识别算法

1. 使用构造识别得到的固定网格中心和相邻节点间距（pitch）。
2. 在每个节点中心右上方截取相对 ROI：中心偏移 `(+0.245, -0.245) × pitch`，边长 `0.43 × pitch`。
3. ROI 归一化到 48×48；灰度通道使用 CLAHE，特征由 HOG、低分辨率灰度和 HSV 饱和度组成。
4. 线性 OpenCV SVM 分两步判断：标记存在性，再判断 01/02 类别。
5. 低 margin 输出 `ambiguous`；没有证据输出 `unknown`；02/03 始终输出候选集合而不强行猜测。

运行时只接收画面像素、固定网格和随应用发布的模型/配置，不读取图片文件名、同名 Markdown、历史结果或数据集答案。

## 931 张 reviewed-931 端到端结果

命令：

```powershell
desktop/bin/.build/venv/Scripts/python.exe tools/evaluate-blackstream-reproduction.py `
  D:/mrfz/blackstream-map-reproduction-20260906/blackstream-map-reproduction-20260906 `
  --datasets reviewed-931 --input-mode source --progress 200 `
  --output D:/mrfz/outputs/task126-reviewed-931-node-markers.json
```

| 指标 | 结果 |
|---|---:|
| 标记正样本 | 935 |
| 存在性 TP / FP / FN | 909 / 1 / 26 |
| Presence Precision / Recall / F1 | 99.89% / 97.22% / 98.54% |
| 严格类别准确率 | 81.39% |
| 02/03 等价组准确率 | 94.22% |
| ambiguous 数量 | 149 |
| 节点标记 ROI 平均 / P50 / P95 | 3.45 / 2.97 / 7.35 ms |
| 全流程平均 / P50 / P95 | 262.19 / 261.60 / 327.04 ms |

931 张 reviewed 标注是 reviewed prototype / proxy labels，且只覆盖 01、02；不能据此宣称七类完整人工 gold 的 100% 准确率。04–07 需要 complex 或人工冻结标注后再评测。

## 接口

native 返回：`nodeMarkers.available`、`algorithm`、`markers[]`、`elapsedMs`。每个 marker 包含 `nodeId`、`status`、`markerId`、`candidates`、`presenceScore`、`roi` 和 `evidence`。`mergeNativeNodeAttributes()` 将其写入节点的 `nodeMarker`、`markerId`、`markerCandidates`、`markerStatus`，网页在节点右上角渲染对应英文资源；ambiguous 显示 `?`，不会覆盖节点语义图标。

## 已知限制与后续

- 当前端到端漏检主要来自构造网格/右上角 ROI 误差和小尺寸标记；下一步应使用内容拟合后的中心及多尺度局部模板复核。
- 02/03 素材不可视觉区分，若业务必须区分，需要提供不同像素素材或文字/上下文先验。
- reviewed-931 没有 04–07 正样本，需补充冻结 gold 后再训练七类分类器。

## 任务 127：三数据集全量评测

| 数据集 | 图片 | 有效节点 | 无标记 | 01 | 02 | 03 | 04 | 05 | 06 | 07 | 真值 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| reviewed-931 | 931 | 24,291 | 23,356 | 777 | 158 | 0 | 0 | 0 | 0 | 0 | 有，proxy/reviewed |
| complex-391 | 391 | 9,318 | 8,912 | 349 | 0 | 0 | 1 | 16 | 0 | 40 | 有，complex |
| ideal-252 | 252 | N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A | 无逐节点标记真值 |

| 数据集 | Presence P/R/F1 | 严格类别准确率 | 02/03 等价准确率 | ambiguous | 标记阶段平均/P50/P95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| reviewed-931 | 99.89% / 97.22% / 98.54% | 81.39% | 94.22% | 149 | 3.45 / 2.97 / 7.33ms |
| complex-391 | 75.50% / 92.61% / 83.19% | 77.83% | 77.83% | 98 | 3.60 / 3.02 / 7.38ms |
| ideal-252 | N/A | N/A | N/A | 97 | 4.33 / 3.68 / 7.64ms |

`ideal-252` 没有 `nodes[].node_marker`，准确率必须记为 N/A 而不是 0%；无监督共输出
368 个候选：01=271、02|03=44、无身份=53。完整 JSON 位于
`D:/mrfz/outputs/task127-complex-391-node-markers.json` 和
`D:/mrfz/outputs/task127-ideal-252-node-markers.json`。
