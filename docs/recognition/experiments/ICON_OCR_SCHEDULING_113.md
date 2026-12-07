# 任务113续：图标辅助的OCR回退调度

## 为什么改变执行顺序

上一轮节点图标复核在完整OCR之后才运行。640宽图中文字已失去笔画，主OCR、宽框、
高分辨率和增强回退重复失败后，图标又给出了明确类别。这浪费了多个ONNX批次的工作。
本轮不增加模型，不降低最终图标确认阈值，首先减少同帧内可避免的重复识别。

## 新顺序

原图解码/归一化 → 拟合网格/道路构造 → Canny文字紧框 → 首遍MAA OCR →
弱文字节点图标复核 → 仅剩余歧义节点多视图OCR → 同帧图标证据融合 → BOSS/核心属性。

接口`nodeIconSchedule=primary|post`及环境`LCB_ICON_SCHEDULE`控制调度。
primary为默认，表示图标在首遍OCR后、回退前执行，不是绕过所有OCR；post恢复上一轮顺序。
`nodeIconMode=off|auto|observe|fuse`依旧有效。只有实际fuse模式才影响OCR回退调度，
observe不跳过任何OCR；auto仍基于源图拟合网格间距小于80px决定是否启用。

仅当以下全部成立，才省略该节点后续OCR回退：

- 图标confirmed、唯一语义、非空节点，分数至少0.80且margin至少0.15。
- 首遍OCR没有已接受的矛盾中文语义；若首遍接受了非空标签，必须与图标一致。
- 同图标多语义的wish继续OCR，不根据颜色随意选得偿所愿/失与得/命运所指。

这些条件比图标最终接受条件更严格。模糊、截断、冲突、证据不足继续原多视图OCR。
首遍OCR结果仍保留在primary。跳过记录为`iconSkippedFallback`，并返回
`iconReview.skippedFallbacks`。同帧计算出的iconEvidence通过字典传给最终融合，
不再次匹配已经识别过的节点；字典在当前请求内生存，不是跨图记忆。

## 时间字段

`timings.nodeOcrMs`不再含前置图标计算；新`iconPrimaryMs`单独记录该开销，
`iconReviewMs`记录最终融合和尚未扫描的少量图标。`batchElapsedMs`仍兼容原接口，
是批处理墙钟时间，包含其内部前置图标部分，不能与iconPrimaryMs再次相加。
完整native.process由评测外部计时；冷启动首帧仍在统计内。

## 如何证明没有用总分掩盖误改

评测脚本在推理结束后才读取标注，并在每个有效槽位保存truth/prediction。
若图标改变语义，另存beforeIcon、iconChange和是否跳过OCR回退。
`iconAudit`区分恢复、误改、改后仍错；`compared-to-primary-only`表示该节点的前值
只是首遍OCR，不是完整旧OCR的反事实结果。不得把710次“相对首遍恢复”称为比旧版多710。

`tools/compare-recognition-reports.py`读取两个已完成报告进行逐槽位比较：相同正确、
相同错误、恢复、退步、改后仍错。不同样本集、不同增强/入口、缺逐槽位记录、真值不一致
直接报错，不补造对照。它只在评测阶段使用，识别器不导入该文件。

```powershell
$env:LCB_ICON_SCHEDULE='post'
desktop/bin/.build/venv/Scripts/python.exe tools/evaluate-blackstream-reproduction.py ../blackstream-map-reproduction-20260906/blackstream-map-reproduction-20260906 --input-mode source --uniform --limit 50 --augmentation lowres --output ../outputs/task113-schedule-post-lowres.json
$env:LCB_ICON_SCHEDULE='primary'
desktop/bin/.build/venv/Scripts/python.exe tools/evaluate-blackstream-reproduction.py ../blackstream-map-reproduction-20260906/blackstream-map-reproduction-20260906 --input-mode source --uniform --limit 50 --augmentation lowres --output ../outputs/task113-schedule-primary-lowres.json
desktop/bin/.build/venv/Scripts/python.exe tools/compare-recognition-reports.py ../outputs/task113-schedule-post-lowres.json ../outputs/task113-schedule-primary-lowres.json --output ../outputs/task113-schedule-paired-lowres.json
```

## 先导实测

50张640宽图逐槽位完全一致：1136相同正确、126相同错误，没有恢复或回退，构造50/50。
平均/P50/P95从331.68/320.23/450.98ms降至273.73/253.62/406.23ms，平均减少17.5%。
540个节点省略OCR回退（其中539个后来改变了主OCR标签）。完整post图标融合比纯OCR恢复707个，没有误改；primary融合
相对其实际执行OCR恢复710个，其中539个只与首遍比较。最终类别依然相同。
单worker实验相同1136正确，但336.82/318.87/510.45ms，慢于4worker，因此保持4。
成对分段均值：OCR由137.97降至77.25ms；图标post为66.73ms，primary为66.92ms，
说明收益主要来自少做OCR回退，而非漏算图标计算。构造仍约110ms，有继续优化空间。
完整回归以`ACCURACY_REPORT.md`和`../outputs/task113-schedule-final-summary.json`为准。

## 范围与下一步

本轮不改变Canny/道路构造、核心匹配算法、OCR模型或BOSS模板。普通集精度回退、部分6a、
核心识别仍是后续独立任务，不以一次调度提速当作任务113完成。
单帧90.02%是这批640增强图的节点准确率，不是整图全正确率，也不代表其它采集域100%。
计时不包含玩家/AP/加工品、实际采集、IPC及渲染；未验证15FPS，低清仍超过200ms。
下一步可对剩余未知凶戾/诡秘加入局部完整alpha图标支持，或压缩构造排序及OCR拒识成本。
必须对新方法逐槽位A/B，继续保留冲突拒识；不能只把阈值放松就宣称改进。
