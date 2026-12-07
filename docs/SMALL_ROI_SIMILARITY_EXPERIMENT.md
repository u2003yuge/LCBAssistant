# 小框多相似度识别实验

## 实验内容

`tools/render-small-roi-similarity-experiment.py` 在固定网格每个节点中心截取 72x72 锚框，并排除玩家 focus 模板。每个锚框同时计算：

- 零均值灰度余弦/ZNCC；
- 全局 SSIM；
- Sobel 梯度余弦；
- HSV 饱和度与明度余弦。

融合分数用于输出 Top-3，图像上绘制锚框、预测模板、融合分数 `S`、ZNCC `Z` 和 SSIM `SS`。

## 3j_8 实测

输出：`../outputs/3j8-small-roi-similarity.png` 与 `../outputs/3j8-small-roi-similarity-results.json`。

27 个模板、31 个固定网格锚框耗时 192.31ms。语义 Top-1 命中 4/31（12.90%），Top-3 命中 6/31（19.35%）；同图当前正式链路为 18/31（58.06%）。可视化同时标注中文预测种类、模板名缩写、融合分数 `S`、ZNCC `Z` 和 SSIM `SS`。因此本实验没有提升准确率，但提供了可解释的分通道证据和稳定的亚秒级耗时。

## 结论

小框不能直接替代完整 ROI。当前主要误差来自节点真实中心偏移、模板显示尺度不一致和公共发光底座。下一步应在小框内部做 ±8--12px 对齐搜索，并用 alpha 距离变换生成中心语义 mask；余弦/SSIM 只做粗筛，最终仍需 masked ZNCC、道路几何和 OCR 复核。
