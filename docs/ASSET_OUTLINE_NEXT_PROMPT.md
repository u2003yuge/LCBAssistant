# 当前白边状态与下一轮询问 Prompt（227）

## 当前进展

- 本轮处理的是 WebM alpha 有损后，原本透明区域出现低 alpha 漏色的问题。用户确认将 `alpha <= 225` 设为全透明，其余继续沿用 217A。
- `tools/outline-distance.mjs` 新增 `clearAlphaAtOrBelow`，对命中像素同时清零 RGBA，避免透明像素 RGB 残色渗入编码；`tools/process-asset-outline.mjs` 在每帧生成主体 mask 之前按可选 `alphaCutoff` 执行此清理，默认关闭，不影响现有正式流程。
- 217A 算法参数保持不变：alpha>250 主体种子、10px 欧氏距离白边、2×轮廓超采样、默认 2.5px 外沿羽化、默认局部时域稳定。
- 实验输出在 `outputs/task225-alpha-cutoff/`：猎犬 proto idle（57 帧）与华法琳 move（77 帧），均为 1000×1000、60fps，输出帧数与输入一致。`compare.html` 可完整动态同步对比 217A 与 225；未覆盖正式素材。
- 任务227确认单纯 cutoff 和三帧共识仍留下阈值种子翻转；`tools/process-asset-outline.mjs` 新增 opt-in `staticSeedRegion`/`staticSeedRegions`，对明确给定的 ROI 做一次全动画种子出现率预扫描，仅锁定达到阈值的局部种子，默认不启用。多个窄 ROI 可在一次预扫描中独立锁定。
- 针对猎犬 proto idle 的 ROI `x=280–509,y=750–829`，95%出现率候选与无锁对照使用相同 cutoff、endpoint consensus 和无损 VP9：ROI 静止白边 Alpha 变化1.50%→0.45%，alpha>250翻转像素846→449，底缘偏移样本28.82%→7.40%，平均绝对偏移0.469px→0.195px，P95 2px→1px；全图静止白边变化2.36%→1.99%。
- 配对动画、Alpha范围/标准差、alpha占比、种子翻转、底缘运动热图位于 `outputs/task227-alpha-stability/index.html`；无损候选没有接入正式素材。需要进一步确认底缘 ROI 在其它动画阶段仍不包含真实动作，再考虑推广。
- 新增静止区域局部锁定回归测试；全量 `npm test` 218/218 通过。新增两条后腿底线专用热图和50/80/95%出现率候选；当前80%候选在该 idle 样本的左右底缘偏移分别为0%和0.17%，但尚未接入正式素材。

## 下一轮询问 Prompt

请基于当前 `D:/mrfz/LCB_Assistant` 工作区，验证 task227 的局部静止种子锁定是否能在保留真实动作的前提下稳定白边，并判断是否适合推广到其他动画。先检查 `tools/outline-distance.mjs`、`tools/process-asset-outline.mjs`、`tests/test_asset_outline.mjs`、`outputs/task227-alpha-stability/statistics.json` 与 `outputs/task227-alpha-stability/index.html`。

`staticSeedRegion`/`staticSeedRegions` 先对整段源动画额外解码一次，在一个或多个矩形 ROI 中统计 alpha>250 主体种子出现率；默认门槛95%，达到门槛的局部像素在每一帧作为固定描边种子，其余区域仍遵循当前 mask 逻辑。首轮使用猎犬 idle 后腿宽 ROI (x=280–509,y=750–829) 和两条窄底线 ROI（左 x=322–383,y=799；右 x=399–461,y=796–798），并与完全相同参数的无锁无损对照配对。正式资产清单未变。当前仅能证明该动画和该 ROI 的效果，不代表同一坐标可用于其它动画。

请先检查 57帧整个循环中后腿 ROI 是否始终代表同一条静止底缘；同时检查 idle 以外的 move/attack/skill 等动作，确认固定种子区不会钉住正在运动的肢体。采用 ROI 之外的 mask 差异、轮廓偏移、动画可视对照、alpha抖动、处理时间和文件大小做消融。若 ROI 不适合跨动作复用，应保留逐动画 ROI 或仅限定 idle；不能把当前矩形或95%阈值直接推广到其它追猎者。所有输出仍写入独立目录，不得覆盖正式素材或原始动画。

---

## 历史 Prompt：task214（已被当前状态取代）

请基于当前工作区，继续评估《明日方舟》角色/追猎者 WebM 棋子白边的可靠性。重点阅读：

- `tools/process-asset-outline.mjs`
- `tools/outline-distance.mjs`
- `tests/test_asset_outline.mjs`
- `docs/ASSET_OUTLINE_PROCESSOR.md`
- `outputs/task214-outline-check/compare.png`
- `outputs/task214-outline-check/alpha-report.json`

当前实现已从重复 3×3 方形膨胀切换为精确欧氏距离场：仅 alpha>250 的像素作为主体；10px 半径内绘制实白，外侧 2.5px smoothstep 过渡；动画按局部 33×33 窗口 IoU 判断是否使用前/当前/后三帧多数 mask，在局部移动时保留当前帧。处理器逐帧流式运行，仅缓存相邻帧。猎犬 proto 与华法琳的 10 段有效动画已经接入 `_outlined_stable.webm`，源动画及 212/213 版仍保留。

验证结果：专项描边测试 12/12 通过；全量 `npm test` 207/207 通过；Electron 实际加载应用后素材修订号为 `20261023-214-outline-distance-v1`；10/10 段动画输入与输出帧数一致。Chromium 1000×1000 alpha 单帧抽样（源 alpha≤16、近白 RGB≥245）显示猎犬近白外圈 20,808→21,442，华法琳 move 12,058→11,220；实白与半透明平滑过渡像素分布也已记录在报告中。因此新版本改善了连续距离边界与过渡平滑，但并未证明所有素材的近白覆盖面积都增加，也未证明整段真实动画没有可见抖动。

请分析以下问题并给出有依据、可实施的下一步方案：

1. 为什么欧氏距离场在华法琳样本上减少了近白外圈总像素？这是从方形膨胀切换到欧氏距离后的合理几何差异，还是 alpha 合成、视频色度子采样或测量方法导致的损失？
2. 如何在保持真实欧氏距离和 10px 实白主体的前提下，补齐尖角/细肢体的白边覆盖，又不简单地盲目加粗整圈？是否适合对 alpha 轮廓做亚像素距离、轮廓超采样或只对高曲率处自适应补偿？
3. 当前局部时间稳定用 IoU≥0.97 与 33×33 窗口。对实际 WebM 全动画，应如何计算运动补偿后的静止区域轮廓抖动，并防止短暂但真实的肢体动作被中值滤掉？请提出可复现的量化指标和测试方法。
4. 当前 VP9 `yuva420p`、CRF20 输出下，是否值得测试更高 alpha/色度质量或不同像素格式？需评估浏览器/Electron兼容、动画体积与实际 160×160 显示收益。
5. 建议先在现有猎犬 idle/move/attack/die 和华法琳六段动画上做哪些消融实验；哪些结果才足以替换默认素材清单？

约束：不要直接覆盖源文件或 212/213 派生文件；所有候选必须使用新文件名；不要仅凭单帧截图宣称时域稳定；明确列出准确率/边缘覆盖/抖动/体积/处理耗时指标。请优先参考距离变换与形态学的原始论文、FFmpeg/OpenCV 官方文档，并提供链接。先检查真实代码与测试，再提出具体建议；除非明确获得授权，不要大规模重写应用。
## 历史 Prompt：task215（已被当前状态取代）

请基于 D:/mrfz/LCB_Assistant 当前代码继续评估角色/追猎者动画白边抖动。先读 `docs/ASSET_OUTLINE_PROCESSOR.md`、`docs/CHANGELOG.md`、`tools/outline-distance.mjs`、`tools/process-asset-outline.mjs` 和 `outputs/task215-outline-scan/temporal-report.json`。

当前正式素材保持214版本：alpha>250主体种子、欧氏距离场、10px实白核心、2.5px外沿 smoothstep、33×33局部时域窗口。处理器默认仍用214参数。215实验候选通过显式 `task215` profile 将时域窗口缩为17×17、外沿过渡缩为1.5px，并只对外沿执行3×3加权扫描；只处理猎犬 idle 和华法琳 move，未接入 manifest。

Chromium在512×512抽样了猎犬24点和华法琳31点（约40ms间隔）。214与215在源动画稳定透明的白边像素上均为0平均相邻alpha变化、0%不稳定像素；候选白边像素面积反而下降约6–8%。所以215没有证明能改善抖动，也不应直接推广。专项测试13/13通过。

请提出下一项可验证、避免只调阈值的实验：优先考虑高刷新率逐帧捕获、播放器实际尺寸/缩放、VP9 alpha编码前后比较，以及将合法肢体运动和静止轮廓噪点分离。请明确需要的数据、指标、失败判据和是否值得改正式素材。不要覆盖源素材或214文件；若生成下一版，继续独立输出并给出询问下一个方向的prompt。
