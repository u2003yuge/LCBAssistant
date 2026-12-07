# 聚类节点局部匹配实验

## 目的

本实验验证“ORB 关键点空间聚类 -> 节点局部 ROI -> 模板匹配”的可行性，不接入正式识别链路，也不读取图片文件名、同名 Markdown、localStorage、历史结果或记忆库。输入只包含截图像素、项目内节点模板和识别输出中的固定网格坐标。

## 当前实现

`tools/render-clustered-node-experiment.py` 输出两条证据链：

1. 原始 DBSCAN-like 聚类：半径 34、最少 8 个关键点，观察关键点自然聚集的位置。
2. 固定网格吸附：将聚类核吸附到最近的固定节点中心，在每个网格单元截取 128x128 ROI。

每个 ROI 对 `assets/nodes/node_color/` 的模板执行 0.16、0.20、0.24、0.28、0.34 五个尺度的快速 `TM_CCOEFF_NORMED` 定位，再在最佳位置计算 alpha-aware zero-mean ZNCC。像素 Top-5 才进入局部 ORB + BFMatcher + Lowe ratio + RANSAC 验证。结果包含关键点数、附近聚类、各尺度位置、Top-3、ORB 内点和组合分数。

## 3j_8 复测

运行：

```powershell
cd D:/mrfz/LCB_Assistant
desktop/bin/.build/venv/Scripts/python.exe tools/render-clustered-node-experiment.py ../outputs/3j8-recognition.json ../outputs
```

结果：地图 ORB 关键点 2200 个，自然聚类 23 个，固定网格候选 31 个，实验耗时约 7304 ms。排除玩家 focus 模板后，语义 Top-1 命中 4/31（12.90%），Top-3 命中 8/31（25.81%）；固定网格位置覆盖 31/31（100%，仅表示采样覆盖，不代表语义正确）。输出：

- `../outputs/3j8-clustered-node-rois.png`：自然聚类 ROI；
- `../outputs/3j8-clustered-node-grid.png`：固定网格吸附 ROI；
- `../outputs/3j8-clustered-node-results.json`：逐候选分数和耗时。

观察结论：

- 关键点确实在节点附近密集，但背景纹理、标题和 HUD 也会形成聚类；自然聚类不能独立决定节点位置。
- 尺寸差异是 ORB 失配的重要原因。260px 模板在 1280px 归一化截图中通常只显示约 40--70px，直接原尺寸比较会改变局部采样结构。
- alpha 裁剪和零均值评分解决了透明 PNG 无效 RGB 造成的分数饱和，但不能消除所有模板的公共发光底座。当前大量 Top-1 仍偏向 `icon_empty_node_focus_view`，说明语义识别还必须加入中心内容 mask、空节点底座证据和构造允许集合。
- 31 个固定网格 ROI 的详尽五尺度扫描约 7.3 秒，证明该版本只适合作为离线诊断。与当前正式链路在同一 `3j_8` 图上的 18/31（58.06%）节点命中相比，本实验语义准确率没有提高；正式链路应缓存缩放模板、先用空节点/颜色/梯度粗筛，再对 Top-K 做精匹配。

## 下一步建议

优先实现中心内容 mask（剔除外圈发光区域）和固定网格几何/道路约束，再做同一 ROI 的多通道灰度、梯度、色度融合。只有在像素候选 margin 低于阈值时才调用 ORB；不要把关键点数量直接当作语义置信度。
