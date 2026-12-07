# 任务113续：低清节点图标复核

## 目的与数据边界

上一轮640像素宽50图中，构造50/50正确，但节点仅429/1262正确。
555个拒识和278个错类包含不少有文字却被OCR判为空地的节点。
本轮增加独立图标复核，不替换已正确工作的高置信OCR，也不读取样本名称或答案。
所有推理输入仍是当前帧像素、发布的地图目录、游戏素材和节点词表。
MAA素材预加载缓存不是截图预测缓存；本轮单帧回归不启用历史结果复用。

## 流水线

1. 原图完整解码，保留完整视野，去连续黑边并返回坐标变换。
2. 空节点/颜色几何锚点拟合实际网格原点与间距，Canny/道路/占用共同排序构造。
3. 原有Canny文字紧框和MAA PaddleOCR识别，保留每个节点的文字和接受证据。
4. 从frameToSource和拟合间距计算源图实际节点间距，默认`auto`仅在小于80px时启用
   图标复核。这是像素预算调度条件，不是指定构造或标签的先验。黑边不改变此条件。
5. 复核unknown、未接受、置信度小于0.8，以及有文字证据的空节点。高置信非空OCR不复核。
6. 以中心±0.4间距取局部图标空间，归一至81×81。模板采用已发布的MAA小核心图，
   0.8/0.95/1.1/1.25四尺度灰度TM_CCOEFF_NORMED。相同语义不同模板先合并。
7. 颜色辅助使用18-bin HSV色相直方图，S>65、V>25，少于10个像素视为无色度证据。
   两个归一化直方图的Bhattacharyya系数与灰度相关分数以0.2/0.8融合。
   颜色只在灰度候选的真实最优位置计算，未使用标注框。默认开启，支持消融关闭。
8. 第一名分数至少0.70、Top2分差至少0.10才确认图标；同一图标多语义的wish
   仍返回得偿所愿/失与得/命运所指候选集，不强行选中文名。
9. 单标签确认后可以恢复拒识/低置信/有字判空。保留`ocrBeforeIcon`、`iconEvidence`，
   新语义来源为maa-icon，不冒充OCR精确命中。BOSS独立六类别属性匹配随后执行。

普通清晰输入的auto通常关闭此复核，可用`nodeIconMode=off|auto|observe|fuse`切换。
`observe`只添加证据，绝不修改语义；`fuse`强制允许复核，不以源图尺度关闭。
`LCB_NODE_ICONS`为同名环境开关；`LCB_ICON_COLOR=0`关闭颜色；`LCB_ICON_WORKERS=1`
可测串行，默认4。这些开关只用于消融，不读取帧文件名。

浏览器预缩放入口通过`nodeIconSourceScale`传递裁剪区域与绘制区域的像素比例，
不上传任何标签或样本标识。原图入口以自己的frameToSource为准；该比例只控制复核
调度，不用于对已经预缩放的图误做原图裁字。55px先导条件漏掉14张间距较大的低清图，
auto仅1004/1262；改80px后重新全量验证，不能把强制fuse数据当成55px的auto数据。

当前发布的MAA小模板目录为24张RGB和1张灰度PNG，不存在透明RGB参与该复核的问题。
不要将这一点外推到完整node_color：其RGBA素材仍必须使用原属性模块的alpha-aware
weighted zero-mean NCC，不能直接丢掉alpha照搬这里的RGB模板分支。

## 提速及其边界

模板加载和尺度预处理只做一次，单节点局部ROI匹配，最多4线程并行节点。
一次转换81×81图块为HSV，不再逐模板重复转换。
依据颜色相似度上限1，融合分数上限为0.8*gray+0.2；按上限排序，只在候选可能进入
前三语义时计算直方图。单测与不剪枝穷举严格比较Top3，非启发式Top-K丢弃。
所有模板灰度分数仍会计算；没有声称实现全图score atlas或GPU推理。

本轮先导灰度复核1012/1262，颜色融合1136/1262；上限剪枝后仍1136/1262。
相应平均耗时310.83、392.43、329.65ms。单次先导计时可能有机器调度波动，
最终默认auto全量数字以ACCURACY_REPORT及`../outputs/task113-icons-auto80-summary.json`为准。
原图100帧强制灰度复核净正确数不变2535/2552，但错类从2增至5、拒识从15降至12，
所以不默认给所有清晰帧强制替换。不是把同样总分视为逐节点无回退。

## 可视化与复现

`tools/diagnose-recognition-113.py`导出实际Canny文字框和蓝色图标匹配框，标签为推理
输出，不绘制真值。`result.json`记录前三模板、灰度/颜色分数、margin、实际匹配box。
图标局部框越出画面时返回unknown，不用补出来的黑色像素认节点。

```powershell
desktop/bin/.build/venv/Scripts/python.exe tools/run-robustness-suite.py --tag task113-icons-auto80 --reviewed --input-mode source
desktop/bin/.build/venv/Scripts/python.exe tools/summarize-robustness.py --tag task113-icons-auto80
desktop/bin/.build/venv/Scripts/python.exe tools/diagnose-recognition-113.py ../示例/3j_8.png --input-mode source --augmentation lowres --output ../outputs/task113-icons-final-diagnostics
```

## 已知限制与下一步

- 图标方法目前只含MAA小模板。完整node_color透明模板仍由原属性链路使用，未在普通
  图标复核中全量回退；不要把当前有限模板覆盖声称为全部类别视觉分类器。
- 相同图标不同名字必须靠文字或规则消歧；强遮挡、动画、高置信OCR错字仍会漏纠正。
- 低清灰度/颜色复核是在OCR全部执行之后增加成本，尚未达到200ms。
  下一轮应测图标先行：明确唯一且强视觉的节点跳过重复OCR回退，仅歧义文字进入OCR。
- 要先记录逐节点恢复/回退而非只看净分，保证常规集无回退。普通构造、6a部分地图、
  实托邦核心/希望的沃土仍需独立优化，不能以低清节点提高代替这些目标。
- 数据包仅有四类BOSS真实覆盖，hard缺金标，核心ideal集无完整节点语义标注。
  当前吞吐不含玩家/行动力/加工品/采集/IPC/渲染，未证明全链路15FPS。
- 浏览器缩放前像素比例已传入原生OCR接口，但浏览器canvas与原生Lanczos缩放并非
  逐像素相同；原生回归90.02%不能直接当作浏览器完整识别正确率。未来应加同批浏览器
  导入端到端测试。没有OCR服务的纯静态网页不会自行执行该Python模块。

参考实现：MAA `RecognitionBridge.cpp` 的query_multi/ROI score atlas，
`NodeDetector.cpp`的节点模板组织；本项目保留其小模板优先思路，不把ORB放在主路径。
OpenCV文档：[模板匹配](https://docs.opencv.org/4.x/de/da9/tutorial_template_matching.html)、
[直方图比较](https://docs.opencv.org/4.x/d8/dc8/tutorial_histogram_comparison.html)。
