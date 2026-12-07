# 节点双框与实托邦诊断

## 范围

本轮实现可选节点框接口及独立离线区域实验，不发布学习权重，不改变正式核心判定。
所有图像推理只接收像素及发布词表/构造。评测标注用于其它拍摄组训练和完成预测后的评分，
不能把折外结果当成未参与方法选择的外部盲测。

## 双框

`recognition/native/paddleocr_recognizer.py` 接受 `diagnosticNodeBoxes: true`。
拟合网格后、文字OCR前调用 `node_region_evidence.detect_node_regions`。
返回的 `nodeRegions` 按 `node:rNcM` 索引，包含归一化帧坐标：

- `searchBox: [x,y,width,height]`：随当前拟合间距缩放的候选区域。
- `observedBox`：该区域内靠近节点中心的Canny连通轮廓外接框；没有观察时为null。
- `status`：`contour-observed` 或 `grid-candidate`，不是语义置信状态。

可视化蓝实框对应observedBox，灰虚框对应仅有候选区域。
OCR返回的 `roi + textEvidence.tightBounds` 单独绘制绿/橙文字框。
图标轮廓尚不稳定，所以文字搜索仍锚定拟合网格，而非硬依赖图标框尺寸。
紧框只表示实际裁剪候选，不保证内部是真文字，空节点附近也可能包含道路纹理。
轮廓可能只覆盖BOSS/遮挡图标的一部分；目前没有框金标，不能声称框定位100%。

## 区域证据

`domain_boundary_evidence.extract_boundary` 将间距归一到约40px，灰度平滑后Canny，
掩掉节点和文字附近，在剩余节点间像素上计算距离变换。
对每个核心、半径2/3的菱形假设采样边界，按边缘距离评分。完整候选用于审计，
图上只画最佳一个假设；空白帧不输出最佳边界。它不是实际边界分割，也不是确认区域。
半径和菱形只属于消融假设，未修改正式玩法距离规则。

独立的 `domainScores` 来自空间/色度/频率/亮度岭回归域头的拍摄组隔离预测，
正分数画橙圈，非正画蓝圈；它不是概率，也不由粉色边界线生成。
`domain-evidence.json` 分别保留外观影响槽位与边界假设推导槽位，禁止混同。

## 实测与局限

252张ideal、128拍摄组，核心可评分246张。普通影响节点F1 85.24%、整域30/177；
沃土F1 72.67%、整域0/42。上述来自域外观头，不是边界检测精度。
纯边界核心普通仅10/204且错认76，沃土0/42且错认14；正式核心仍98/246。
道路/背景/动画边缘干扰，以及菱形与实际圆角贴图不匹配，使本轮边界方案不可部署。
完整实验平均644.28ms，边界阶段21.21ms，未达200ms。详细分母及拒识见准确率文档顶部。

## 复现

从项目根目录运行，输出全部位于外层目录：

```powershell
desktop/bin/.build/venv/Scripts/python.exe tools/evaluate-core-spatial-114.py --output ../outputs/task115-boundary.json
desktop/bin/.build/venv/Scripts/python.exe tools/visualize-domain-115.py ../outputs/task115-boundary.json --output ../outputs/task115-domain-visuals-final
desktop/bin/.build/venv/Scripts/python.exe tools/diagnose-recognition-113.py ../示例/6a.png ../示例/3j_11.png ../示例/3j_8.png --input-mode source --core --output ../outputs/task115-dual-boxes
```

ideal核心评测本身不执行节点OCR；可视化工具会从像素重新执行节点OCR，
不是读取核心报告的空文字结果或标注填充。每图目录保留recognition.json、双框图、
区域观察图、掩膜后的实际Canny图及domain-evidence.json。图片均不叠加真值。
下一轮优先使用 `docs/实托邦描述.md` 中14种边缘方向/圆角与发布贴图，
对四节点围成的单元做方向梯度和Chamfer验证，再用邻接一致性组装区域。
需要与当前域头做消融，不能单凭更好看的边界宣称精度提升。
