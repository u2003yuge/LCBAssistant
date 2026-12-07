# 任务113续：未知节点透明核心复核

## 实际问题与两种实验

上轮640宽50图准确1136/1262=90.02%，剩余126错节点中，未知凶戾/诡秘占比较大。
MAA小模板包含圆形底座和光晕，截图同位置受背景、动画和缩放影响，整矩形相关分数
会被外围像素拖低。完整node_color的alpha提供了稳定实心内容与外围透明光晕的区别。

先尝试将模板作GaussianBlur以模拟低清成像，sigma0.7得到1058/1262=83.84%，
sigma1.2得到962/1262=76.23%，均回退，不能启用。该实验保留为
`LCB_ICON_TEMPLATE_BLUR`，默认0；缓存按sigma区分，范围0到4，NaN拒绝。
原始报告`../outputs/task113-templateblur07-lowres.json`和`task113-templateblur12-lowres.json`。

第二种实验在灰度/色相图标弱分差时，用完整RGBA图标的稳定核心匹配，得到1205/1262。
对上轮逐槽位新增69正确、零误改：47未知凶戾、22未知诡秘；其它类别结果不变。
不是提高所有候选分数后强选Top1，也未放宽最终接受门槛。

## 算法与接口

仍保留Canny拟合网格、MAA OCR首遍、图标辅助省略回退、最终语义融合。
`node_icon_verifier.refine_alpha_candidates`只处理MAA+HSV前三候选包含hide_battle或
hide_invisible，且第一名分数<0.80或Top2分差<0.10的情况；高置信候选不重做。
`LCB_ICON_ALPHA=off`恢复旧方法，默认on。当前不是为所有类别运行完整node_color。

固定游戏素材：

- `assets/nodes/node_color/icon_hide_battle.png`：未知的凶戾。
- `assets/nodes/node_color/icon_hide_invisible$0.png`：未知的诡秘。

匹配直接复用`node_attributes.match_artwork`和`masked_zncc`：

1. 用拟合节点中心与间距定位，取中心±1间距的原彩色局部区域并转灰度。
2. 依间距的0.75/0.9/1.05/1.2/1.35缩放完整RGBA画布，不旋转。
3. alpha<0.55权重置零；外于画布中心0.42边长半径区域也置零。其它像素权重为alpha。
   透明RGB、低透明光晕和边角不进入均值、方差和相关计算，不将透明区填黑后匹配。
4. 在中心±0.10间距平移范围内，用alpha加权零均值NCC匹配，逐尺度取最优。
5. 只有核心分数超过原候选分数才更新该候选，重排已有前三语义。
   原灰度/色相及baseScore保留；alphaScore、alphaRecovered、box追踪新证据。
6. 最终仍需score>=0.70且margin>=0.10才confirmed；同图标多语义保留候选集合。
   是否省略OCR回退仍用更严格的0.80/0.15条件且必须无文字冲突。

两个分支都是[-1,1]归一化相关证据，但支持区域和色相融合不同，分数不等于概率。
核心分数替换须以逐槽位消融验证，不可声称已跨所有图标校准。若隐藏类不在原前三，
目前不会被完整素材重新召回；这是当前速度/覆盖限制。

局部灰度替代整帧灰度仅减少工作量，单测确认非整数拟合网格的分数和全图匹配框一致。
PNG模板静态缓存允许；绝不读取样本名称、标注、历史预测或跨截图记忆。

## 性能与可视化

首轮全图灰度版平均266.60ms，局部版268.62ms，正确数均1205；没有仅因局部代码少就
宣称确定提速。准确图标使更多节点不用跑OCR回退，有机会抵消新增相关匹配成本。
最终默认全量以`../outputs/task113-alpha-final-summary.json`和准确率报告为准。

```powershell
desktop/bin/.build/venv/Scripts/python.exe tools/run-robustness-suite.py --tag task113-alpha-final --reviewed --input-mode source
desktop/bin/.build/venv/Scripts/python.exe tools/summarize-robustness.py --tag task113-alpha-final
desktop/bin/.build/venv/Scripts/python.exe tools/visualize-icon-core.py
desktop/bin/.build/venv/Scripts/python.exe tools/diagnose-recognition-113.py ../示例/3j_8.png ../示例/3j_11.png --input-mode source --augmentation lowres --output ../outputs/task113-alpha-diagnostics
```

蓝色匹配框表示RGBA画布最优位置，不代表画布内每个像素都参与评分；
`visualize-icon-core.py`同时导出原RGBA显示、权重mask、参与RGB，便于检查。
诊断JSON记录真实候选及得分来源，不使用真值画框。

## 未完成事项

没有解决同图标不同中文名称、隐藏类不在Top3或被完全遮挡的情况。先导低清尚28拒识和
29错类，整图节点全对26/50，不是95%的图全对。BOSS身份仍13/18，本轮不冒称六类改善。
核心和部分6a另有独立难点，普通构造仍未恢复任务112水平。低清还在约270ms，
单帧200ms、尾延迟、全字段与真实视频15FPS没有达成。本轮无安装包。
