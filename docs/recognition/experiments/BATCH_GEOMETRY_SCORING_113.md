# 构造批量评分与按需尺度扩展

## 目标与边界

上一轮独立标题和局部网格支持使普通931图构造全部命中，但平均231ms、640宽307ms。
本轮不改OCR模型、节点接受阈值、Canny阈值公式或样本标注，重点去除候选和评分的
重复计算。保留独立单帧推理、跨分辨率、黑边与6a局部网格能力。

实际全量数字以`ACCURACY_REPORT.md`最新部分与`../outputs/task113-vector-final-summary.json`
为准。100图先导、性能分析器输出不能冒充全量速度；分析器会增加函数调用开销且
多线程累计时间不是端到端时间，不能简单相加。

## 1. 按需补查尺度

`map_registration.model_has_full_seed`在当前拟合原点/间距上，使用与正式枚举相同的
横纵偏移范围及视野边界，判断是否至少存在一个完整网格候选。不是只看网格长宽，
还考虑相位：尺寸看似能放下，但所有平移都错过有效范围时仍应补查。

`LCB_SCALE_EXPANSION=needed`默认：对标题确认楼层的形状，只有至少一个拟合尺度不能
生成完整候选时，才对各尺度单独保留完整/部分网格。所有尺度都能完整放下时，共用
原有支持度排序与同分保留，不再为每个尺度各保留一批多余起点。

`all`复现上一轮的无条件按尺度扩展；`LCB_FLOOR_PARTIAL_SCALES=0`关闭标题触发扩展；
`LCB_PARTIAL_MULTI_SCALE=1`仍是更广泛的全形状实验，不作为默认。
没有从文件名、答案或上帧结果决定是否展开。6a先导仍172.57px、原点(-14.93,-4.39)。

## 2. 批量构造评分

原`score_construction`对每个候选重复解析拓扑、创建小数组、调用均值和clip。
现在对同一形状的发布构造一次建立如下成员关系：

```text
valid[构造, 格子]       有效节点占用mask
expected[构造, 道路]    应有道路mask
absent[构造, 道路]      不应有道路mask
```

每个拟合起点只计算一次Canny/颜色格子特征和道路距离变换采样。将它们排列为一维
数组后，在上面三个mask中按行批量归约，计算所有该形状的构造得分。
发布拓扑在本次识别开头解析一次，各起点复用；不缓存任何截图结果。

原公式保持：节点密度/颜色分离、软占用一致性、应有与不应有道路均分、道路命中比例，
再结合锚点解释率与可见比例。未出现在可见道路表中的边不参与分母；不可见格子不当作
负证据；有效可见节点少于3个保持score=0/visibleFraction=0。

`LCB_CONSTRUCTION_SCORING=vector`默认；`reference`使用原逐构造公式，但同样复用
本帧已解析拓扑，避免比较中人为给旧路径加入额外解析开销。
Top3、子分数、margin、gridSeed与ambiguous字段兼容。浮点求和次序可能产生极小
误差，单元测试对全部构造和多种可见性要求12位小数一致，真实回归还比较最终决策。

## 3. 精确灰度百分位

Canny光照比例仍使用灰度90百分位；改用已有256桶直方图函数计算相同线性插值百分位，
避免对整张uint8平面排序/分区。没有把百分位改成近似值，也未修改阈值公式。
原有测试将0/2/50/90/98/100百分位与NumPy参考逐项对照。

## 4. 验证

```powershell
desktop/bin/.build/venv/Scripts/python.exe -m unittest discover -s tests -p "test_*.py"
desktop/bin/.build/venv/Scripts/python.exe tools/run-robustness-suite.py --tag task113-vector-final --reviewed --input-mode source
desktop/bin/.build/venv/Scripts/python.exe tools/summarize-robustness.py --tag task113-vector-final
```

`test_construction_batch.py`覆盖全部发布形状、随机格子证据、缺道路、0/15/60/100%可见
及无道路/全有效格子情况，逐子分数对照参考实现。`test_floor_title.py`补充尺寸可容纳
但相位不合适、完整尺度无需展开、完整小尺度与局部大尺度并存。

`compare-recognition-reports.py`新增registrationChanges和ambiguityChanges，和节点
恢复/退化、构造改变分开报告。网格坐标1e-6以内视作浮点误差，不是识别阈值。
比较只在推理之后读取已完成报告，结果不会反过来输入识别器。

核心、六BOSS、真实视频15FPS仍是完整目标的一部分。本轮提速不能替代这些字段的
独立准确率与端到端录像验证。尤其不得把缺标签hard预测统计成100%正确。
