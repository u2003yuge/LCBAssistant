# 楼层标题与网格起点的独立证据

> 后续性能优化见`BATCH_GEOMETRY_SCORING_113.md`：`LCB_SCALE_EXPANSION=needed`仅在
> 某个拟合尺度没有完整候选时补查局部网格；`all`保留下文原始逐尺度扩展供对照。
> 构造评分已增加数学等价的批量实现，最新准确率/耗时以准确率报告顶部为准。

## 本轮解决的问题

任务113的网格已经按当前图的空节点锚点拟合间距，不再固定101px；但仍有两个结构性问题。
第一，顶部可读的楼层标题没有进入原生构造评分，几何相近的跨层构造容易混淆。
第二，`seed_candidates`按空节点支持度仅保留前4个起点；少量锚点可能同时符合多个
起点，正确起点还没经过道路/占用评分就被枚举顺序淘汰。

本轮不更换OCR、不放宽节点阈值、不读取样本文件名或标注。采用独立标题OCR与同分
网格候选保留。真实数据、速度、逐槽位回退以`ACCURACY_REPORT.md`最新一节为准。

## 标题模块

`recognition/native/floor_title_recognizer.py`只接收当前BGR图、OCR回调与归一化内容框。

1. 从去黑边、等比补边归一化的`contentRoi`定位横向35%至65%、纵向前5.2%的标题区。
   不以图片分辨率或特定样本名选择位置。没有传入内容框时用当前图像估计内容边界。
2. HSV筛选浅色低饱和度文字，横向闭运算连接字符；选靠近区域中央的宽文字连通域，
   加2px边距。把标题左侧独立的楼层徽章排除，避免多读徽章造成整个序列置信度下降。
3. 对实际紧框使用已有MAA识别模型，batch宽度上限192。没有连接域时沿用Canny紧框。
4. 仅完整中文标题与7个发布标题之一完全一致、OCR置信度不低于0.80才确认；去掉非
   中文字符，不使用模糊楼层猜测。缺字、错字、低置信读数返回`unknown`。
5. 保留`roi/box/raw/confidence/status/floor/algorithm`。诊断注册图中的粉框就是实际
   标题OCR框，框下方显示读数。标题字典有与发布配置逐项一致的测试。

原生标题区域与旧前端`config/floor-recognition.json.titleRegion`不是同一个入口；
本轮没有改旧前端标题匹配器的ROI，不能声称所有浏览器独立算法同时更换了策略。
网页使用原生服务时会走本轮模块。新的冻结软件包尚未生成，不声称旧安装包已更新。

## 构造融合

原生`paddleocr_recognizer.process`在构造识别时调用标题模块。标题不是普通节点候选，
不会竞争作战/不期而遇等类别，也不参与玩家标记模板扫描。

几何模块保留全部构造候选，标题确认后：

```text
combinedScore = 0.8 * geometryScore + 0.2 * sameFloor
```

保留原始`geometryScore`、`floorScore`、`geometryTop1`和`floorConflict`；重新计算
Top3与margin。标题未知时完全沿用几何排序。标题确认但目录没有该楼层时，保留几何
候选用于诊断，但置`unsupportedFloor=true`并把首选标为歧义，不能以其它楼层冒充。
几何分数低于0.5、融合margin低于0.035、可见有效节点比例低于0.75，或最优构造仍与
确认标题冲突时，Top1继续标为`ambiguous`。分数不是校准概率，不因为标题确认就忽略
道路和占用冲突。

`floorTitleMode=on/off/observe`请求字段或`LCB_FLOOR_TITLE`环境变量控制；默认on。
off沿用旧几何链路；observe只输出标题证据不影响排序。`floorTitleMs`单独计时，
`constructionMs`不重复包含标题耗时。独立单帧评测不开启静态结果缓存。

## 网格候选

`recognition/native/map_registration.py`仍按当前图锚点两两距离提出间距、最小二乘
联合拟合间距和相位。支持度是锚点落在矩形网格内的加权残差分数，不是节点语义答案。

默认`LCB_GRID_SEED_TIES=1`保留支持度不低于原第4名的全部起点（1e-6仅容纳浮点差异），
再由Canny道路、占用、锚点覆盖评判。每个起点的支持度只计算一次，避免排序与截断重复
计算。设0恢复旧前4候选，便于独立消融。

这没有解决所有缩放歧义。空节点稀疏时，半间距也可能拟合锚点；且旧auto部分网格策略
只在没有任何完整候选时回退，可能让半间距的完整小网格压掉真间距的截断大网格。
6a局部截图就是这种风险，不能只看构造ID判断定位正确。

为此，默认`LCB_FLOOR_PARTIAL_SCALES=1`：仅对已确认标题所指楼层的网格形状，分别
按每个拟合尺度生成完整或部分候选；其它楼层仍保留旧几何候选，标题不直接排除它们。
这只扩充当前像素支持的候选，没有根据某张图的名字指定间距。设0可关闭此扩充。
没有可靠标题时不会自动扩张所有形状，避免大范围截断网格既拖慢速度又增加偶合匹配。

`LCB_PARTIAL_MULTI_SCALE=1`是更宽泛的全形状实验，默认0。局部6a的全扩张先导耗时
388.53ms，标题定向扩张先导299.41ms，两者均找回172.57px间距、约(-14.93,-4.39)
起点；旧策略错误选择86.29px。先导单帧含冷启动，不代替全量性能结论。截图被裁切、
右侧UI遮挡和放大图标仍影响节点OCR，几何拟合成功不代表6a所有节点内容均已正确。

## 评测与复现

```powershell
desktop/bin/.build/venv/Scripts/python.exe -m unittest discover -s tests -p test_floor_title.py
desktop/bin/.build/venv/Scripts/python.exe tools/run-robustness-suite.py --tag task113-floor-scales-final --reviewed --input-mode source
desktop/bin/.build/venv/Scripts/python.exe tools/summarize-robustness.py --tag task113-floor-scales-final
desktop/bin/.build/venv/Scripts/python.exe tools/diagnose-recognition-113.py ../示例/hard ../示例/6a.png --input-mode source --output ../outputs/task113-floor-diagnostics
```

评测新增独立标题确认数、覆盖率、已确认一致率、与楼层标注不一致数。标题参考只在推理
返回后由已知构造的发布楼层取出，缺真值不计分。这不是独立人工标题金标：复杂组
CF4-67147d9fa6与CF4-943a2227dd实际标题为“未萌生的摇篮”，机器候选模板归在第四层，
故`floorWrongAccepted=2`表示与模板楼层不一致，不可解释成两次OCR错读；原计数保留，
不擅改标注。逐图保存原始文字证据、是否实际融合以及
几何Top1，避免把标题成功冒充整个几何成功。

节点准确率、构造Top1/Top3、歧义数、核心、BOSS、时间仍分别报告。ordinary/complex
标注来源不同，不合成一个模糊的“总准确率”；无金标hard只输出预测诊断。
