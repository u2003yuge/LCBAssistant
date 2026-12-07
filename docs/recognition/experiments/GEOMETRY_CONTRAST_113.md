# 任务113：构造用亮度归一化与错误阶段诊断

## 问题和假设

此前50张均匀选取的原图构造50/50，但像素经`0.6 * I + 12`变暗后只剩39/50。
同样像素中的空节点NCC锚点通常仍存在，间距拟合仍得到相同格距；道路Canny证据却发生
改变，导致相邻构造甚至较小的半间距网格获胜。问题不只是某个分类阈值不合适。

旧构造灰度分支使用第90百分位相对95的比例调整Canny阈值，并把比例截在0.65到1.20。
不同楼层背景、亮图标和UI改变分布，截断也不能消除亮度偏移。因此同一条道路的边缘强度
变化后不一定仍被检测到。OCR图像和构造图像应采用各自适合的预处理，而非全部套一套增强。

## 实现

`canny_construction_recognizer.py::geometry_gray`在地图搜索ROI的灰度上取2%、98%分位数：

```text
L = percentile(gray, 2)
H = percentile(gray, 98)
J = clip((gray - L) * 255 / (H - L), 0, 255)
```

若有效灰度跨度不超过12，则保留原灰度，避免近乎平坦区域的量化噪声被放大。
只在构造Canny/Chamfer和占用边缘分支使用J。空节点模板、彩色占用输入、节点OCR、
六BOSS素材匹配和实托邦核心仍读原来的彩色图。无图像旋转、无文件名/真值/历史答案输入。
开关`LCB_GEOMETRY_CONTRAST=percentile|legacy`保留旧链路供消融。
全量消融通过后默认设为percentile。正式实现用256级灰度直方图累计计数求分位秩，再以
线性插值还原NumPy默认percentile定义；构建256元素映射表后用OpenCV LUT处理整张灰度图。
不再对几十万像素反复排序/构造浮点中间图。单测验证分位值及每个输出像素与原实现一致。

当J的输入变为正比例亮度变化`a*I+b`且未出现饱和截断时，L和H也相应线性变化，
归一化后理论上抵消a、b；实际uint8取整和重采样仍会造成少量差异，不声称像素完全相同。
局部非线性阴影、遮挡、低对比原图中已经丢失的边缘不能仅靠这一操作解决。

## 另一个独立对照

原Lab色度计算误用了L/a通道而非a/b。`LCB_LAB_CHROMA=ab`允许在所有标量和积分图
路径统一切换为真正色度，`legacy`保持旧路径。单独开启ab的50张变暗测试仍是39/50构造、
1146/1262节点，没有实测增益。因此不能仅凭此数学修正就宣布找到了这组错误的根因。
正式结果需注明所用模式，不把ab与亮度归一化两项效果混在一起。

## 先导配对结果

固定reviewed-931的均匀选样索引，标签只在native推理返回后计分，单帧不启用历史缓存。

| 设置 | 测试组 | 构造 | 节点 | 平均/P50/P95 ms |
|---|---|---:|---:|---:|
| 旧构造灰度 | 50张变暗 | 39/50 | 1146/1262 | 226.88/226.24/278.05 |
| 仅ab色度 | 同50张变暗 | 39/50 | 1146/1262 | 229.60/228.73/275.46 |
| 亮度分位归一化 | 同50张变暗 | 50/50 | 1253/1262 | 234.27/232.26/281.66 |
| 旧构造灰度 | 100张原始 | 99/100 | 2505/2552 | 206.35/205.45/256.63 |
| 亮度分位归一化 | 同100张原始 | 100/100 | 2535/2552 | 214.48/212.51/272.63 |

报告：`../outputs/task113-chroma-ab-dim.json`、`task113-contrast-dim.json`、
`task113-contrast-none100.json`。旧100图耗时来自上轮等价提速先导，解码历史策略不同，
因此时间只供背景比较；本轮是否达200ms以最终完整解码全量回归为准，不通过挑选旧快数据宣传。
这些参与过开发的样本不等于独立留出测试。全量/增强各组最终数字见ACCURACY_REPORT。

## 错误阶段统计

评测脚本新增`nodeFailureStages`以及只统计正确构造帧的`conditionalNodeFailureStages`。
将每个错误真值节点归入互斥四类：

- missing-slot：算法没返回该槽位。
- text-gate-miss：真值不是空节点，但文字存在性检测没有通过。
- ocr-rejected：通过文字检测却被OCR输出未知节点。
- wrong-class：其余错误，包括通过OCR但判错标签、把空地判成文字节点。

四类总和等于真值数减正确数；额外预测槽位仍通过原precision/F1计罚，不混入这个分母。
构造错误也可能制造文字漏检，因此必须同时看条件统计，不能把所有错误都归罪于OCR。
这只是可观察的失败阶段，不是断言其根因：错误裁框可能仍表现为text-gate-miss。

## 下一步

最终复现命令（默认percentile，不需要额外环境设置）：

```powershell
desktop/bin/.build/venv/Scripts/python.exe tools/run-robustness-suite.py --tag task113-contrast-final --reviewed --input-mode source
desktop/bin/.build/venv/Scripts/python.exe tools/summarize-robustness.py --tag task113-contrast-final
desktop/bin/.build/venv/Scripts/python.exe tools/diagnose-recognition-113.py ../示例/3j_8.png --input-mode source --augmentation lowres --output ../outputs/task113-contrast-lowres-diagnostics
```

先验证普通、复杂、黑边、变暗、低清和遮挡组，避免只用亮度增强的成功代替全场景验证。
低清若以文字存在性漏检为主，优先验证尺度规范后的文字带检测；若通过检测却CTC拒识，
再考虑原图低置信回退、节点图标小模板、模型训练。不要靠降低接受阈值强行把unknown变Top1。

第一轮全量结果已给出下一步明确依据：640宽50图构造50/50，但节点429/1262。
833个错节点分为555个OCR拒识、278个错类，没有text-gate-miss或missing-slot。
这不证明文字紧框完美（框不准也可能通过hasText），但排除了“全部是Canny没有框到”这一
解释。需要检查实际裁图与原素材匹配/CTC解码，继续扩大框选或放宽检测阈值不是首要操作。
普通集正确构造帧中的233个错节点为210拒识、23错类，也没有文字门控漏检。
复杂集正确构造帧则有170个门控漏检、430拒识、192错类，必须按组区别对待。

## 参考与方法边界

- OpenCV官方直方图说明源码：
  https://github.com/opencv/opencv/blob/4.x/doc/tutorials/imgproc/histograms/histogram_equalization/histogram_equalization.markdown
  本轮实际通过raw.githubusercontent.com读取成功。它解释的是累计直方图均衡化；本轮并没有
  调用equalizeHist，而是保留线性灰度关系的分位拉伸，不能将两者混称。
- OpenCV文档站同类教程本轮HTTP403：
  https://docs.opencv.org/4.x/d5/daf/tutorial_py_histogram_equalization.html
  未声称成功读取该页面内容。
- NumPy percentile定义： https://numpy.org/doc/stable/reference/generated/numpy.percentile.html
  用于本轮分位数边界；线性亮度不变性的推导和本项目回归是选用它的直接依据，
  不是某篇文章保证黑流树海场景必定100%。
