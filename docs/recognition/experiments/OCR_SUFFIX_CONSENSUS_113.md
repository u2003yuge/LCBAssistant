# 任务113：OCR短名称冲突与图标仲裁

## 实际断点

3j_11/r4c3不是没有识别到完整文字。原结果保留：主OCR“作战”0.9899、
备用OCR“紧急作战”0.959，均为词表精确匹配；最终合并仅偏向主结果，留下错误。
相同帧上的MAA小模板+HSV复核将紧急作战排第一，分数0.84139，领先0.23725。
普通作战灰度匹配也高，但颜色支持仅0.19809；紧急作战颜色支持0.99893。
因此问题是两条已有证据未用于解决冲突，而不是需要降低OCR接受阈值。

先导证据：`../outputs/task113-suffix-probe.json`。工具
`tools/probe-ocr-suffix-conflicts.py`每次从原图片像素重新推理，不读取旧报告或标注。
路径仅用于定位输入；节点中心来自本次拟合网格，非按文件名固定坐标。

## 独立仲裁模块

`recognition/native/ocr_suffix_review.py`：

1. 只处理primary/fallback均accepted、exact、置信度>=0.80的冲突。
2. 名称不同且存在后缀包含关系，当前结果必须仍是两者之一；已拒识或已被其它证据
   改成第三类的节点不自动覆盖。不是只要长名称就选长名称。
3. 若本帧已有iconEvidence则复用，否则调用既有全类MAA图标分类。只在必要时计算，
   不增加任何OCR，也不读取前一帧结果或样本缓存。
4. 图标唯一候选confirmed，分数>=0.80、语义分差>=0.15且支持两个OCR名称之一，
   才选择该OCR视图；也允许图标支持短名称，不建立“长的一定对”规则。
5. 两个高置信文字彼此矛盾而图标不确定/支持第三类时输出未知节点，保留ambiguous
   证据；不伪造合并概率。后续现有低置信复核仍按正常逻辑处理。

`suffixConflictReview`包含冲突名称、完整图标证据和状态；改变时保留beforeSuffixReview，
主/备用OCR原始值不改。选中备用文字后rawText、confidence、semantic和decision一致更新。
节点位置、构造、道路和属性规则不变。显式nodeIconMode=off时不偷偷开启图标算法。

接入于原iconReview后、源文字补查前，单独记录suffixReviewMs及reviewed/changed计数。
`LCB_OCR_SUFFIX_REVIEW=1`启用（源码默认），0回退。正式数字见准确率文档最新节。

## 风险与验证

OCR同词表相似分差不是概率，两视图也不是独立随机证据。这里依赖不同模态的图形
与颜色支持，不把两个OCR置信度相乘。粒子、核心和标记遮挡仍可能让图标含糊。
边界风险是增加拒识、或者图标受干扰错误仲裁，必须在完整普通/复杂/增强组分别统计
恢复、原正确退化、changed-still-wrong以及新增拒识，不能只报告净提高。

`tests/test_ocr_suffix_review.py`覆盖完整名与短名双向选择、非后缀冲突跳过、低置信跳过、
图标第三类/低分/低margin拒识、本帧证据复用、缺中心跳过和保留原始OCR记录。
本地14图先导（13有真值）324→325/334，唯一变化为3j_11/r4c3作战→紧急作战，
构造13/13保持。该图已用于开发，不是未见过的盲测数据。

## 复现实验

```powershell
$env:LCB_OCR_SUFFIX_REVIEW='1'
desktop/bin/.build/venv/Scripts/python.exe tools/run-robustness-suite.py --reviewed --input-mode source --tag task113-suffix-candidate
desktop/bin/.build/venv/Scripts/python.exe tools/evaluate-local-pixel-samples.py ../示例 --output ../outputs/task113-suffix-local-candidate.json
```

候选报告是开发实验；最终默认和全量速度以准确率文档顶部为准。不会因为修复一张图
而宣称全部字段100%或完整15FPS。实托邦核心域边界与视频动态字段仍是独立待办。

## 未采用的补充实验

普通组D0173/r4c3同样存在主OCR作战0.925、备用紧急作战0.9719；图标给出紧急作战
0.79260/margin0.17798，不足仲裁要求，所以错误作战变为未知节点而非算作正确恢复。
这里保留严格0.80门槛，不把“非常接近”当成通过。

完整透明图标alpha灰度复核：紧急作战0.77705、作战0.75643，差距仅0.02062。
去背景并没有分开两个形状高度相似的图标，不接入正式融合。
细尺度诊断：原0.8/0.95/1.1/1.25改为0.8到1.25步长0.025，全类别共同参加，
紧急作战仅升至0.79992/margin0.18530，依旧不足。不能为单例四舍五入或改变阈值。

`classify_icon(..., refine_scale=True)`仅供诊断，默认False；模板尺度集合为缓存键，
不污染生产四尺度缓存，也不缓存截图。该模式不用共享相关实验，仍使用OpenCV。
`probe-ocr-suffix-conflicts.py`输出原尺度、细尺度、alpha以及两路OCR证据，
具体结果在`task113-suffix-alpha-probe.json`和`task113-suffix-fine-probe.json`。

八组候选配对结果：普通正确数24289/24291不变，仅D0173由错误变拒识，其它所有组
节点/构造/网格/Top-3/属性均不变；用户示例恢复1节点。全量没有原正确退化，但
普通拒识从1增至2。最终默认重新跑八组并核对源码哈希，不能拼接候选耗时。

最终验证已完成：`../outputs/task113-suffix-final-summary.json`与8个paired报告，
全组原生源码哈希匹配。41JS+148Python通过，本地最终关闭324/334、开启325/334。
hard/3j_11/6a实际框诊断在`../outputs/task113-suffix-final-diagnostics/index.html`。
八组准确率、拒识、native与pipeline时延以`ACCURACY_REPORT.md`顶部为准。
