# 任务113：源图文字补查的分级调度

## 本轮动机

上一轮宽输入补查在普通931图全部运行，实际仅3节点恢复；平均多11ms。3j_8等空节点
已由MAA图标明确确认，但原OCR文字门控把玩家标记的斜线当成文字，再做宽OCR没有意义。
优化目标是在不读取文件名、答案或历史预测的前提下，削减无效工作，而不是放宽阈值。

## 单因素与组合对照

`LCB_SOURCE_LABEL_REVIEW`的模式：

- `0`：关闭，上一轮正式默认，可显式回退。
- `1`：上一轮宽输入实验，三条文字带及字形紧框全部宽192批量识别。
- `gated`：仅新增确认空节点门控，其他裁剪、模型输入、词表和接受规则同`1`。
- `compact`：继承门控，紧框宽96先识别；仅对置信度>=0.85、完整词表名称且图标候选
  支持的紧框，将其对应的原始文字带送入宽192复核。无字行则不做补查，保留原预测。

完成gated/compact两套8组对照后，源码默认设为`compact`；函数独立调用的历史默认
`mode='broad'`不变，既有调用接口保持兼容。已有安装包不会因修改源码自动更新。

确认空节点门控要求现有`iconEvidence.status=confirmed`且唯一标签为空节点；歧义或
多标签不会跳过。没有根据楼层、角色占位或数据集记录ID推断节点类型。

最终仍要求两个不同源图裁剪范围支持同名，其他高置信完整名称冲突则拒识。相关裁剪
并不独立，不能合成概率；结果依旧保留每个实际OCR框、原文和置信度。
返回`mode/skippedConfirmedEmpty/crops/reviewed/changed/elapsedMs`便于核算真实工作量。

## 标注冲突复核

上一轮记为未知变错误BOSS的`CF3-a256017cbb/node:r4c4`，本轮核查实际像素后发现：
游戏节点文字清楚显示险路恶敌，而机器候选标注写曲折密道。构造3g本身判断相同。
本轮不改标签、不剔除样本、不在识别中增加特判，仍计为与现有标签不一致。
但不能把这个案例直接用作OCR幻觉证据，或据此阻止合理的BOSS恢复。

原图、实际紧框及文字：
`../outputs/task113-label-gate-before/000-a256017cbb17ab60dc7282bf38e23090329e6c0ef36c041228e14f9b386639e9/`。
其中`label-review-crops/r4c4-3.png`可独立核查文字；不是从标注生成图片。

## 复现

```powershell
$env:LCB_SOURCE_LABEL_REVIEW='gated'
desktop/bin/.build/venv/Scripts/python.exe tools/run-robustness-suite.py --reviewed --input-mode source --tag task113-label-gated
desktop/bin/.build/venv/Scripts/python.exe tools/summarize-robustness.py --tag task113-label-gated

$env:LCB_SOURCE_LABEL_REVIEW='compact'
desktop/bin/.build/venv/Scripts/python.exe tools/run-robustness-suite.py --reviewed --input-mode source --tag task113-label-compact
desktop/bin/.build/venv/Scripts/python.exe tools/summarize-robustness.py --tag task113-label-compact
```

正式选择、逐节点恢复/退化与平均/P50/P95用时见`ACCURACY_REPORT.md`最新章节。
不得用诊断冷启动单张用时替代全量计时；构造、核心和低清仍需要独立检查。

## 性能证据

单因素gated普通931图：与宽输入实验的全部节点、构造、拟合网格、歧义、BOSS一致，
仍恢复3个普通节点。复核图数931→108、裁剪2825→329；832个确认空节点直接跳过。
补查平均11.03→1.33ms，完整平均223.90→216.77ms。这里可明确归因的是减少了
候选和OCR计算量；完整耗时还受其余阶段及系统负载影响，不把全部差额归于此模块。

紧框优先compact普通931图：相同节点/构造/属性，仅9个裁剪进入OCR，补查平均0.167ms，
完整均值215.59ms。其余目标虽然做了廉价字形定位，但无合理字行就不调用模型。
因此只有完整pipeline时间能代表实际工作量，不能用“9裁剪”推算整张图只需0.167ms。

复杂391图从gated到compact：1245→67个OCR裁剪，补查均值13.87→1.28ms，完整均值
237.23→224.57ms。全部节点、BOSS、构造、拟合位置和歧义结果一致；不是通过少报
拒识或漏掉有效槽位来提速。还需以增强回归判断跨分辨率鲁棒性。

两套8组完整评测均已完成。gated相对于旧宽输入、compact相对于gated的所有逐槽位、
构造、gridSeed、ambiguous、BOSS与核心预测完全一致，五组增强也无变化。
正式默认报告以`../outputs/task113-label-cascade-final-summary.json`为准，不拼接候选时间。

最终默认普通213.86/212.55/260.45ms、复杂226.44/216.28/309.96ms，低清274.39ms，
核心288.80ms。普通相对于上轮关闭补查耗时基本相同，但保留3节点和1BOSS恢复；复杂
多2节点且耗时略增3.54ms。不能声称比关闭补查提速，只能说比全宽补查更省。
41项JS、123项Python测试通过，最终8组匹配当前源码哈希；hard实际框位于
`../outputs/task113-label-cascade-diagnostics/index.html`，无真值不报hard准确率。

## 局限与下一步

本轮是调度和前置门控优化，不是新的OCR模型；当前低清640仍1212/1262、核心98/246。
源图字形与辉光粘连的6a BOSS仍可能无法形成紧框，不能把无框误解释为不存在节点。
无紧框保留原链路的unknown/empty结果与其原始证据，界面仍需人工确认不确定项。
相关裁剪不是独立观测；若要以统计概率融合，必须在独立采集组上校准，不能把多个
增强视图数量当置信度。内部遮挡仍未完整分割，不能保证看不见的部分也恢复正确。

普通候选profile统计：构造约113ms、主OCR约50ms、解码约17ms、归一化约11ms、
图标复核约9ms、属性约8ms，补查已经低于1ms。后续性能应转向前两项或二进制视频
输入，而非继续微调本分支。数据包缺真实视频，15FPS仍不能由单帧约200ms推导。
