# 任务113：核心外观实验与属性模板预计算

## 结论与范围

普通节点、构造与核心不是同一个准确率。本轮独立重跑252张专项截图，对204张普通
实托邦源、42张希望的沃土源进行评分，另外6张按原有可评分条件排除，不修改标注。
同位置、同尺度的高通/梯度匹配并未超过旧核心方法，因此不接入正式判定。
正式改动只有BOSS/核心的发布模板预计算，保留旧公式、尺度、框、分数和拒识阈值。

这批数据已用于开发，不能称未参与调参的外部盲测。报告详见
`../outputs/task113-core-shape-probe.json`及`ACCURACY_REPORT.md`最新部分。

## 为什么不能一张核心模板通吃

数据包`reference/prototypes/ideal-domain-detection/README.md`明确区分：

- 普通实托邦存在源外观及受影响节点滤镜，显示bug时其中一个可能缺失。
- 希望的沃土没有普通源的额外放射纹样，需要联合节点滤镜与空间形状判断。
- `sourceVisibility`、`domainVisibility`、`sourceSlot`是独立标注字段；不能因
  缺少放射纹样就擅自把希望的沃土排除评分，或把其源位置当作不可评分。
- `hope.png`是另外的界面素材。未证实它出现在地图源位置，不把文件名称当视觉证据。

参考包提到的训练分类器没有源码/权重随该README放在本地原型目录，不能声称已迁移。
它报告的分组验证数字不等于本项目成绩，也不能直接加载对本测试集训练的权重再声称盲测。

## 独立实验算法

实验入口`tools/probe-core-shape-113.py`，纯像素方法在
`recognition/native/core_shape_probe.py`。正式识别器不导入该实验模块。

1. 调用现有完整地图链路，从当张像素独立拟合网格，取得有效节点中心与间距。
2. 以拟合间距归一化到64px，而不是按截图分辨率猜固定比例。
3. 对发布的`weather_eye_main.png`生成0.65至1.65倍间距、步长0.1的模板。
4. 掩膜仅保留半径0.20至0.48倍模板宽度的环带，减少中心节点图案影响。
5. 分别构造高通、Sobel梯度幅值、alpha与Canny证据。高通为灰度减GaussianBlur，
   sigma=2.5；梯度为Sobel X/Y的幅值；Canny使用40/120。
6. 每个节点允许归一化坐标下6px平移，同一候选位置、尺度融合多通道分数。
7. 比较暗形状、亮形状、纯梯度、明暗兼容、原alpha相关等八种方法。
8. 保持旧接受工作点score>=0.18、margin>=0.035，同时报告不经过拒识的Top-1。
   不为各方法单独调阈值；Top-1也不占优，问题不只在阈值。
9. 所有推理完成后才读取标注评分。推理输入不含路径、ID、答案或历史预测。

这里的环带、sigma、尺度集合是明确的实验选择，不是已证实最优的参数。
实验同时改变了归一化、尺度和部分特征，不能把其退化单独归因于“同坐标融合”。
若继续消融，须一次只改一个因素，并保持独立验证集。

## 全量实验结果

下表普通源分母均204；“确认错误”指有源正例中定位到错误节点，不是无源误报率。

| 方法 | 确认正确 | 未拒识Top-1正确 | 拒识 | 确认错误 |
|---|---:|---:|---:|---:|
| 正式旧方法 | 98 | 152 | 105 | 1 |
| 暗形状高通 | 0 | 6 | 198 | 6 |
| 亮形状高通 | 72 | 86 | 127 | 5 |
| Sobel梯度 | 62 | 85 | 132 | 10 |
| 暗形状+梯度 | 0 | 2 | 203 | 1 |
| 明暗兼容+梯度 | 79 | 91 | 121 | 4 |
| alpha对高通 | 59 | 84 | 128 | 17 |
| alpha对Canny | 3 | 35 | 163 | 38 |
| alpha同坐标双通道 | 75 | 117 | 125 | 4 |

沃土42张：旧方法全拒识；明暗兼容+梯度正确1张、错认3张；alpha对Canny正确1张、
错认11张，其余方案也无净改进。不能因偶然命中1张就宣称沃土链路可用。
全部八种实验共享部分计算，总增量平均/P50/P95为347.28/366.42/483.31ms，
不是单个方案耗时，也不包含完整上游地图识别；不适合直接上线满足200ms目标。

## 保留的等价性能改动

`recognition/native/node_attributes.py`把模板准备与图像相关计算拆开：

```text
prepare_zncc(template, mask)
    -> mask, weight, centered*mask, templateEnergy
match_prepared(sceneROI, prepared)
    -> 原公式masked ZNCC分数图
```

`cached_scaled_artwork(relative, size, annular)`使用128项有界LRU，只保存发布素材的
缩放结果、掩膜及统计量；不保存输入图像、节点位置、推理结果或标签。
`LCB_ATTRIBUTE_TEMPLATE_CACHE=0`关闭缓存，复算同一公式供对照；默认1。
旧`masked_zncc`接口保留，`match_artwork`仍接受RGBA数组，另外可用发布相对路径启用缓存。

测试覆盖旧公式逐元素等价、RGBA与路径入口等价、缓存开关等价、换图重新计算、空掩膜
和图像小于模板的边界。完整回归及同组开关计时见最新准确率报告，不能用孤立微基准
替代完整流程耗时。没有更换OCR、节点阈值、构造评分或玩家规则。

同代码完整252图缓存开关对照：关闭345.18/347.46/436.49ms，开启
280.25/281.33/339.78ms（平均/P50/P95），平均减少18.81%，核心/网格预测无变化。
41项JS、100项Python测试通过，8组源码哈希校验通过；普通平均仍204.95ms，低清280.72ms，
不能把核心提速当作完整目标已完成。

## 可复现命令

在项目目录执行，输出均位于外层`../outputs`：

```powershell
desktop/bin/.build/venv/Scripts/python.exe tools/probe-core-shape-113.py
desktop/bin/.build/venv/Scripts/python.exe tools/run-robustness-suite.py --reviewed --input-mode source --tag task113-attribute-cache
desktop/bin/.build/venv/Scripts/python.exe tools/summarize-robustness.py --tag task113-attribute-cache
$env:LCB_ATTRIBUTE_TEMPLATE_CACHE='0'
desktop/bin/.build/venv/Scripts/python.exe tools/evaluate-blackstream-reproduction.py ../blackstream-map-reproduction-20260906/blackstream-map-reproduction-20260906 --datasets ideal-252 --input-mode source --output ../outputs/task113-attribute-cache-off-ideal.json
$env:LCB_ATTRIBUTE_TEMPLATE_CACHE='1'
```

`compare-recognition-reports.py`增加BOSS和核心字段比较，不能再以节点标签不变代替
属性结果不变。汇总增加核心accepted、wrongAccepted、acceptedAccuracy与rejected。

## 下一轮建议

1. 先为核心建立同位置、同尺度、同预处理的单因素消融，不再一次替换整套证据。
2. 探索受影响节点的空间/频率特征，加上候选核心周围影响域一致性。参考资料用曼哈顿
   域，而历史需求写过欧氏距离；要以游戏规则和独立区域标注核对，不能悄悄修改玩法。
3. 若离线训练小型分类头，按captureGroup隔离训练/验证；同视频不同帧不得分开。
   测试推理只加载冻结参数，不读取训练图片/节点库；训练数据与评测数据使用情况必须公开。
4. 引入独立无核心负例，报告无源误报、正例定位错误、拒识三项；普通931图没有完整
   核心金标，不能把全部图擅自当无核心负例。
5. 沃土需单独证据链，不能强套放射模板；显示bug或多个中心等价时保留ambiguous。
6. 低清节点、六BOSS剩余两类真实数据、完整视频端到端耗时仍是未完成项。

参考：OpenCV模板匹配官方接口
<https://docs.opencv.org/4.x/df/dfb/group__imgproc__object.html>；本轮实证来源为本地
数据包README和独立执行结果，不把未复现的参考成绩作为本项目成绩。
