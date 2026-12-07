# 任务 112：地图配准、实际裁框与 OCR 复核

## 问题定位

旧链路归一化到 1280×720 后，默认所有截图节点间距约 101px。数据集中的实际游戏地图
会缩放和平移：一层代表图的间距约 173px；五层代表图虽然间距约 101px，第一列却位于
x≈187 而非 x≈121。归一化分辨率相同不代表地图缩放相同。

旧 `MAP_ROI=(79,95,1022,504)` 右边界为 1101，一些最右节点中心已接近 1093，节点和
中文会被截断。OCR 搜索带直接来自旧 SEEDS，因此错误构造和错位裁框共同造成大量空节点
与乱码。此前诊断画的是构造推算矩形，不能据此判断 Canny 实际截取了什么。

另外查到两个评测问题：`空节点` 与 `林间空地` 未统一；同位置错误类别没有计入 FP/FN。
任务 111 的节点 F1 不能继续用作同口径基线。新评分把错误类别同时记为一次 FP 和 FN，
空节点统一到 `林间空地`，不进行其它模糊真值修正。

## 实现与接口

`recognition/native/map_registration.py` 独立负责像素配准：

1. 在 `(16,55,1248,560)` 广搜索区扫描 MAA `empty.png`，使用 13/17/21/25/31px 五个
   尺寸的 `TM_CCOEFF_NORMED`。局部极大值 + 12px 跨尺度 NMS 输出独立空节点证据。
2. 少于五个模板锚点时补充 Hough 圆心。Hough 只提供几何证据，不产生中文语义。
3. 用候选间距 78..190px 与点坐标的模格残差做一致性评分，最小二乘拟合横纵共同间距和
   平移。保留两个不同间距假设，避免缺列时倍频/半频歧义直接被定死。
4. 枚举符合可见范围的格网起点。每个构造尺寸先按锚点解释程度选前四个起点，再做 Canny
   道路/占用评分。全图共享灰度、Canny、距离变换、HSV、Lab 和积分图。
5. 联合评分为 `0.72*原视觉评分 + 0.28*锚点覆盖率`。小构造必须解释全图锚点，避免只
   覆盖大地图中间一小块仍取得高分。无可靠配准时保留旧几何回退并明确报告状态。

`constructionRanking` 新增兼容字段：

```json
{
  "searchRoi": [16, 55, 1248, 560],
  "registration": {
    "status": "registered",
    "anchors": [{"center": [500.5, 240.5], "box": [492, 232, 509, 249], "score": 0.9}],
    "models": [{"origin": [500.5, 240.5], "step": 101.0, "support": 12}]
  },
  "candidates": [{
    "id": "5c",
    "gridSeed": [187, 144, 101, 101],
    "mapRoi": [144, 101, 995, 490],
    "anchorCoverage": 1.0,
    "visualScore": 0.97,
    "score": 0.9784,
    "margin": 0.15,
    "ambiguous": false
  }]
}
```

`gridSeed` 为归一化帧绝对坐标 `[ox,oy,sx,sy]`。`mapRoi` 是由拟合网格和留白计算的
地图边界；`searchRoi` 是产生像素证据的广搜索范围，两者用途不同。静态模板缓存与本帧
几何计算不读取样本文件名、标注、历史识别或 localStorage。

最终可视化检查还发现部分三/四层第一排节点在y≈75，旧的起点下限105会将它们排除。
搜索上边界已从85移动到55，候选首行下限改为65，同时保持HUD其它区域不参与节点锚点
评分。此处必须让像素搜索与候选网格覆盖同一区域，不能只扩大其中一个。

`paddleocr_recognizer.py` 的节点 OCR、玩家候选、监控签名现在共用 `gridSeed`。文字带
尺寸按实际间距缩放，边界裁剪后的 ROI 原点也随之修正，防止绘图时重复叠加错误偏移。
`fixed-grid-recognizer.mjs` 使用原生返回的同一组坐标，避免 Python 正确但浏览器再次按
旧格网摆框。公开节点 ID、catalog 和旧算法调用保持兼容。

## Canny 小框与 OCR

保留 MAA 同源 PP-OCRv3 rec/CTC。新增 `label_band_edges`：先统计局部 Canny 每行的边缘
密度，选择主要水平文字带，移除延伸到文字下方的细竖线，再提取紧框。输入 OCR 的仍是
紧框内的原彩色像素，不是二值边缘图。

旧逻辑仅因框宽>=65px就把“作战”补成“紧急作战”，在放大截图或道路污染框时会严重误报。
默认关闭这条宽度猜词逻辑；保留真正 OCR 文本及词表解析、原有多视图回退和冲突拒识。

实验开关（仅供独立进程 A/B）：

|变量|默认|对照|
|---|---|---|
|`LCB_GRID_MODE`|`adaptive`|`legacy` 固定旧 ROI；`expanded` 只扩大 ROI|
|`LCB_OCR_LABEL_BAND`|`1`|`0` 恢复旧 Canny 紧框|
|`LCB_OCR_WIDTH_SUFFIX_GUESS`|`0`|`1` 恢复旧宽度猜词，仅用于消融|

## 新模型的实际试验

已下载 RapidOCR 转换的 PP-OCRv5 mobile rec ONNX 到外层 `../reference-models/rapidocr/`。
没有替换生产资产，没有后训练。模型原始输入支持 `N×3×48×W`，输出 18385 类，实验
直接读取 ONNX 内置字符表并校验类别数，防止错用旧 MAA 字典。

`tools/compare-registered-node-ocr.py` 在 reviewed-931 均匀选取 40 个 manifest 索引，
所有模型使用同一份当前像素链路产生的 Canny 小框；完成推理后才读取标签评分。
对比当前生产回退链路、MAA 单次 96px、v5 单次 96px 与 320px。结果见
`../outputs/task112-ocr-comparison.json`；完整数字写入 `ACCURACY_REPORT.md`。
本轮 v5 未超过当前生产链路，尤其宽到 320px 时更慢，因此保留现有模型。

如进一步训练，应使用 `ocr-crops/` 导出的真实裁图，由人工校正标签后建立训练清单，按
原始录像/场景分组划分 train/validation/test，避免相邻帧泄漏。自动预测只是待复核稿，
不能把它直接当训练真值。首先解决误裁和遮挡，再判断是否有必要微调识别模型。

## 可视化与复现

每图目录在 `../outputs/task112-recognition/<recordId>/`：

- `canny-recognition-overlay.png`：实际 `textEvidence.tightBounds`，加最终预测标签。
- `ocr-search-rois.png`：额外灰框显示实际搜索带；灰框不是 Canny 检测框。
- `registration-anchors.png`：空节点模板/Hough 几何证据与拟合地图范围。
- `canny-map-roi.png`：构造链路实际广搜索区的 Canny。
- `ocr-crops/`：每个实际紧框的原彩色裁图与预测清单，标记 `humanReviewed=false`。
- `result.json`、`report.md`：预测、评分与证据；真值只在评分文件中，图像不画真值。

所有图均在算法使用的 1280×720 归一化帧坐标中绘制；`source.png` 保留输入用于对照。
空地没有中文，可能没有紧框；道路/光效可能产生被预筛拒绝的紧框，图中如实保留。
这不等于为每一个节点虚构完整图标 Canny 框。

```powershell
desktop/bin/.build/venv/Scripts/python.exe tools/evaluate-blackstream-reproduction.py ../blackstream-map-reproduction-20260906/blackstream-map-reproduction-20260906 --output outputs/task112-final-v3-reviewed-931.json
desktop/bin/.build/venv/Scripts/python.exe tools/ablate-map-roi.py --limit 100
desktop/bin/.build/venv/Scripts/python.exe tools/compare-registered-node-ocr.py --limit 40
desktop/bin/.build/venv/Scripts/python.exe tools/visualize-blackstream-reproduction-failures.py --count 24
desktop/bin/.build/venv/Scripts/python.exe tools/visualize-blackstream-reproduction-failures.py --evaluation outputs/task112-final-v3-reviewed-931.json --count 12
```

## 当前限制

- 当前广搜索仍排除 HUD，完整格网候选要求主要节点在屏幕内；出屏、地图拖动、详情面板
  遮挡不是已经解决的场景。`6a` 示例存在上方出屏和右侧详情面板，仍会混淆。
- 稀少空节点、重复半间距、亮背景圆形纹理可能影响配准，应保留候选 margin 和 ambiguous。
- 当前构造端仍会对 ambiguous Top-1 展开 OCR。识别结果应继续由现有确认/稳定化流程处理，
  不可把每帧 Top-1 当作可直接驱动追猎者的真实事件。
- 本轮没有改写全图 16:9 自动归一化。宽图有地图出屏时，下一步应增加保全图的 letterbox
  坐标变换，并同步调整 HUD ROI，不能只在一处修改 resize。
- 上一帧缓存是可选监控功能，全量评测没有启用。模型/模板缓存不含样本答案。
- 本轮不发布安装包；开发链路使用更新源码，已有打包二进制仍是旧版。

## 资料与资产来源

- [OpenCV template matching](https://docs.opencv.org/4.x/df/dfb/group__imgproc__object.html)
- [OpenCV Hough circles](https://docs.opencv.org/4.x/d4/d70/tutorial_hough_circle.html)
- [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR)
- [RapidOCR 模型仓库](https://www.modelscope.cn/models/RapidAI/RapidOCR)
- [MAA](https://github.com/MaaAssistantArknights/MaaAssistantArknights)

PP-OCRv5 mobile SHA-256：`5825fc7ebf84ae7a412be049820b4d86d77620f204a041697b0494669b1742c5`；
字典 SHA-256：`d1979e9f794c464c0d2e0b70a7fe14dd978e9dc644c0e71f14158cdf8342af1b`。
文件经 ModelScope API 列表与下载后散列核对，位于外层参考目录，未进入发行资源。
