# 任务113续：识别词表与节点目录完整性

## 结构性问题

本轮检查普通集的149个狭路相逢拒识、32个险路小径拒识时，发现两类名称根本不在
`config/node-recognition.json`。原生`resolve_node_text`只能从调用方词表中返回名称；
即使MAA OCR输出正确中文，也会被词表解析拒绝。不能将这些全部归因于OCR模型或模板质量。

游戏类别独立依据为外层路线规划器`data/knowledge/black-flow-rules.v0.1.json`，
其中明确列出狭路相逢与险路小径；MAA源码BlackFlowModel和本地化也有duel/evacuate。
现有`assets/recognition/maa/blackflow/duel.png`与`evacuate.png`已发布，却未进入原生
小模板目录。此前交接中“缺少小模板”的说法不准确，实际是接入遗漏。

补目录不是读取样本答案。推理仍只收当前截图字节、游戏词表与发布模板，不收样本名、
同名Markdown或历史预测。标注只在完成推理后用于评分；不从标注自动扩张运行时词表。

## 拆分实验

1. 只补OCR词表和界面语义/素材映射：狭路相逢为duel、险路小径为exit_path/evacuate。
   保持险路尽头final和险路恶敌battle_boss独立，不以共有“险路”前缀合并标签。
2. 再独立测试接入已发布的MAA小模板，比较低清恢复与负类误改，不调整匹配阈值。

词表先导50原图1253→1261/1262，8恢复0误改；平均211.08ms、P50 205.51、P95 268.60。
640宽先导仍1205/1262，平均269.52ms。不能把词表补齐当作低清问题全部解决。
原始报告`../outputs/task113-vocabulary-pilot-none.json`、`task113-vocabulary-pilot-lowres.json`。
全量最终结果以准确率报告与对应summary为准。

只补词表的普通931图24153/24291=99.43%，比旧版新增181正确、0误改，
149狭路相逢和32险路小径全部读对；构造928/931不变。
接入模板的低清先导1205→1212/1262=96.04%，5狭路相逢、2险路小径恢复，0误改。
小模板现在默认complete；`LCB_ICON_CATALOG=legacy`跳过新增两模板，缓存键包含目录版本。
普通高分辨率仍默认不做图标复核，词表收益和小模板收益不能混为一项。

## 回归边界

新增单测从实际发布词表解析两类中文并确认三个出口类互不混淆；界面节点资产策略也覆盖
duel/exit_path。新增评测configHashes，记录词表和拓扑JSON的SHA256；只记录Python源码
hash不能证明两次实验用了相同识别配置。汇总与逐槽位对照保留这些配置校验值。

`tools/audit-node-vocabulary.py`只读取已经完成的评测报告，统计各类真值槽位正确/拒识/缺失，
列出不在发布词表的名称及数量，绝不自动写入识别词表。其逐类比例是正确/真值槽位，
不含额外预测槽位，不能冒称完整precision。报告记录审计配置hash是否与推理一致。

```powershell
desktop/bin/.build/venv/Scripts/python.exe tools/run-robustness-suite.py --tag task113-catalog-final --reviewed --input-mode source
desktop/bin/.build/venv/Scripts/python.exe tools/summarize-robustness.py --tag task113-catalog-final
desktop/bin/.build/venv/Scripts/python.exe tools/audit-node-vocabulary.py ../outputs/task113-catalog-final-reviewed-full.json --output ../outputs/task113-catalog-vocabulary-audit.json
```

不更换OCR模型、不增加识别记忆、不用真值确定ROI、不把阈值微调作为修复。
普通集构造回退、部分6a、核心与真实视频15FPS是独立未完成问题。
