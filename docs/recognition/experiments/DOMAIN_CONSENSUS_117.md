# 任务117：实托邦边界方向与核心共识

## 改动目标

延续任务116的四节点方格方向素材候选，不回退到整图记忆或文件名查表。重点区分三个问题：核心位置、影响节点集合、可见边界。一个指标提高不意味着另外两个已经解决。

新模块：`recognition/native/domain_tile_consensus.py`。

## 特征与评分

1. 复用生产 Canny 构造的实际拟合网格，从相邻四个节点围成的方格提取40×40图像。不是在每个节点中心贴边界素材。
2. 使用14种发布 `area_tile` PNG 的 Alpha。RGB几乎全白，不包含实际边界形状。
3. 排除角上节点及部分文字范围。原始Sobel梯度保留强度，而归一化方向特征除以局部梯度幅值，降低道路、文字等强边缘对区域边缘的压制；以幅值下限避免放大近乎平坦区域的数值噪声。
4. 同时消融高通亮度、无符号梯度幅值、高通/原始梯度联合。每帧每格只提取一次，多候选复用矩阵乘法结果；缓存只包含发布模板核，不包含截图、标签或预测。
5. 根据每个候选核心、半径2/3、曼哈顿/欧氏距离生成每格四角占用位，转换为预期边界方向。没有将某一种距离定义强行写回玩法。
6. 比较四种评分：边界均值、带支持数的评分、域外边界矛盾惩罚、同格其它方向竞争惩罚。这些是消融，不是全部合入生产。额外惩罚的效果并不总是更好。
7. 分差必须比较两个不同核心节点，不能用同一核心的两个半径作Top-2，否则会产生错误拒识。图像无正证据时核心候选为null。

## 核心共识

旧核心已确认时保持原结果；仅对拒识执行补查。中心纹样Top-1、原始梯度边界Top-1和归一化方向边界Top-1必须指向同一节点，中心相关分数必须为正。

三个测量不是统计独立的概率，因此不能把共识当作概率乘积或100%确信。它是待验证的工程规则，不保证沃土可识别。沃土没有普通实托邦的中心纹样，不能用普通核心的确认率代替沃土数据。

`LCB_CORE_BOUNDARY_REVIEW=consensus` 启用实验补查，默认off。复核证据放在 `coreDetection.boundaryReview`，原分数和分差保存在 `primaryEvidence`，不伪造更高的置信度。

`LCB_CORE_BOUNDARY_REVIEW=multiscale` 额外用56×56方格重算两个边界头，四个边界候选和中心纹样都需同意。它是采样分辨率稳定性检查，不是引用另一张截图或历史记忆；同样默认关闭。更严格共识仍可能错认，必须报告而不能默认为已解决。

请求 `diagnosticDomainConsensus:true` 返回 `domainConsensusEvidence` 和 `timings.domainConsensusMs`。影响域在 `variants.orientation-mean.affectedNodeHypothesis`，始终标注为未确认，不覆盖 `areaEffect`，也不直接驱动追猎者。`compact=True` 仅计算原始梯度与方向两个头，结果与完整消融对应项一致。

## 评测与可视化

```text
desktop/bin/.build/venv/Scripts/python.exe tools/evaluate-domain-consensus-117.py
desktop/bin/.build/venv/Scripts/python.exe tools/evaluate-domain-consensus-117.py --compact --augmentation lowres --output ../outputs/task117-lowres.json
desktop/bin/.build/venv/Scripts/python.exe tools/evaluate-domain-consensus-117.py --compact --augmentation dim --output ../outputs/task117-dim.json
desktop/bin/.build/venv/Scripts/python.exe tools/evaluate-domain-consensus-117.py --compact --visual-every 12 --output ../outputs/task117-final.json
desktop/bin/.build/venv/Scripts/python.exe tools/verify-domain-multiscale-117.py
```

每轮全部ideal-252从原图重新识别，推理结束后才读取sourceSlot/domainSlots评分。没有训练权重，没有读取文件名、Markdown、历史预测或localStorage作为识别证据。标签仅用于评测，不参与候选排名；本数据已参与方法选择，所以属于开发回归，不是外部盲测。增强图也不能算独立拍摄样本。

核心统计仅使用可见、无构造标注问题的246图（普通204、沃土42）。影响域统计可见且无结构问题的219图（普通177、沃土42）。报告确认正确、错误接受、拒识、未确认Top-1，以及域TP/FP/FN、P/R/F1、完整集合exact；不混淆分母。

可视化每12张取一张，橙圈为域候选，粉色十字为边界核心候选，灰格为实际采样范围，附原始分数JSON。不覆盖任何真值，也不把候选画成已确认。

## 局限及下一步

- 方向特征提升影响节点集合，并不自动提高沃土核心命中；半径、裁切、遮挡及同形边界可能导致多中心歧义。
- 对无实托邦截图与完整边界像素缺少独立金标，不能声称误报率或边界IoU达标。
- 本轮域F1属于纯素材算法，不能与任务114的按拍摄组训练外观头混为一谈。
- 下一步优先增加无实托邦负例、沃土独立拍摄组与低清边界标注，再用原图像素识别难度/半径、边界可见性和连续帧进行约束；不以强制Top-1或单纯降低阈值消除拒识。

最终数据与耗时见 `ACCURACY_REPORT.md` 顶部。200ms全链路与15FPS不是本轮已经达成的目标。
