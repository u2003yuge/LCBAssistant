# MAA 黑流树海识别框架分析

## 迭代 103 落地状态

当前 LCB 已把 MAA 的“固定 ROI、小模板/小词表优先、持久模型实例、识别与业务分离”原则落地为一条更适合黑流截图的 native 链路：Canny/距离变换只负责构造道路和文字边界，PaddleOCR recognition 模型一次处理整帧节点 batch，只有歧义节点才做第二种预处理。实现和完整消融见 `FAST_NODE_OCR_ARCHITECTURE.md`。

本轮没有照搬 MAA 的逐 ROI OCR 调度。实测共享 ONNX Session 的逐节点并发会产生严重争用；单 batch 更快且 P95 更稳定。也没有让 ORB/SIFT 回到主链路：固定网格中文文字的 CTC 识别在已知构造条件下已达到 152/152，ORB 继续只适合作为低置信图标或玩家模板的回退证据。

本文基于外层参考目录 `../MaaAssistantArknights-dev-v2/` 的公开代码整理，说明 MAA 如何从截图得到黑流树海地图、节点、连线和玩家位置，并给出对 LCB Assistant 的落地建议。本文描述的是识别与状态确认，不代表 LCB 会自动操作游戏。

## 一、整体调用链

```text
Controller 截图
  -> BlackFlowTaskPort::refresh
  -> BlackFlowMapObservationSource::recognize
  -> BlackFlowMapAnalyzer::recognize
  -> FrameNormalizer
  -> NodeDetector
  -> EdgeDetector
  -> MapRecognitionResult
  -> Observation / Session 合并
```

MAA 将图像识别封装为独立的 perception 层，再由 task/session 层消费结果。识别器不直接决定路线或追猎规则；上层根据带置信度的观察结果更新会话，遇到失败或冲突时停止推进。

## 二、截图规范化

入口是 `BlackFlowTaskPort`：它从 Controller 获取当前截图，记录截图耗时，然后交给 `BlackFlowMapObservationSource`。

`BlackFlowMapAnalyzer` 要求输入为非空 `CV_8UC3` BGR 图像，并按楼层选择地图 profile。当前实现的固定网格为：

| 楼层 | 行数 | 列数 |
| --- | ---: | ---: |
| I | 3 | 5 |
| II | 4 | 5 |
| III | 5 | 7 |
| IV | 5 | 8 |
| V | 5 | 10 |

`FrameNormalizer` 将画面统一到 1280x720 的逻辑画布：

- 严格检查源图与 16:9 的相对误差，超出容差直接失败；
- 不裁剪画面，只做等比例目标尺寸缩放；
- 缩小时使用 `INTER_AREA`，放大时使用 `INTER_CUBIC`；
- 返回源尺寸、目标尺寸、缩放比例、插值方式和耗时，便于诊断。

这一步让模板、网格和 ROI 使用稳定坐标，不必为每个截图分辨率维护一套参数。

## 三、资源加载与模板分数图

`RecognitionBridge` 读取模板 manifest、模板图片、OCR 标签、节点类型映射和阈值。模板按角色分组：

- `empty`：空节点或节点底座，用于定位网格；
- `current_marker`：当前人物位置；
- `node_marker`：线人、流窜居民等附加标记；
- `ordinary`：普通节点图标/文字；
- `special`：险路尽头、险路恶敌等特殊节点。

初始化阶段会检查 manifest 和图片是否存在。依赖不完整时识别器不会半初始化，而是返回明确错误。

加载后，MAA 会针对地图 ROI 对每个模板进行一次 `cv::matchTemplate`，建立 `RecognitionScoreAtlas`。后续查询单元格、找最高分、找多个命中都复用这张分数图，避免对每个网格重复扫描整张地图。默认匹配路径基于 MAA `Matcher` 的 `TM_CCOEFF_NORMED`，并可在预处理层切换 RGB、HSV、灰度或掩码。

## 四、网格定位

黑流地图识别不是完全自由的 Hough 网格检测。默认策略是“楼层固定几何 + 空节点锚点微调”：

1. 根据楼层 profile 生成预设 origin、横纵间距和所有网格中心；
2. 在整图分数图中用高阈值空节点模板寻找锚点；
3. 将锚点命中映射到最近的预设格子；
4. 汇总多个锚点相对预设位置的 X/Y 偏移；
5. 分别取偏移中位数，整体平移网格；
6. 将平移量限制在小范围内，防止一帧误匹配把整张图移走。

`GridReconstructor` 还提供 origin、spacing、residual 和中心点拟合能力，但 BlackFlow 的默认配置采用 `FixedGrid`，优先保证固定关卡构造下的稳定性。地图 ROI 配置为 `[79, 95, 1022, 504]`。

## 五、节点识别

`NodeDetector::detect` 在修正后的网格上逐格评估，核心顺序如下：

1. 读取空节点模板命中，确认该格子是否有节点底座；
2. 对每一行截取 OCR ROI，执行 MAA `OCRer`；
3. 将 OCR 矩形按网格中心归属到列；
4. 合并被切碎的中文 OCR 片段；
5. 仅使用 manifest 中的正式节点名称白名单做语义匹配；
6. 对候选名称计算中文字符 Levenshtein 相似度，并同时检查阈值与第一/第二候选的差距；
7. 查询特殊节点模板；
8. 按优先级选择特殊模板、OCR、空节点模板或未知结果；
9. 计算亮暗状态、附加标记、存在置信度和证据来源。

因此，节点语义不是“看到一个图标就直接认定”，而是位置证据、模板证据和 OCR 语义的组合。短名称需要更严格的相似度条件，避免单个汉字或短词误识别。每个节点会携带行列、视觉中心、类型、显示名、OCR 原文、相似度、来源、置信度和诊断证据。

## 六、当前人物位置

MAA 使用 `current_marker` 模板在地图 ROI 中寻找最高分命中，再将命中中心匹配到最近网格中心，并检查允许距离。成功后写入当前标记、分数和节点 ID。

如果当前格子没有通过其它证据识别出节点，MAA 会把它提升为空节点，避免人物标记遮挡节点底座导致当前位置从结果中消失。

## 六点一、内容类型的最终判定顺序

每个固定网格单元最终按以下优先级决定“属于什么内容”：

```text
特殊节点模板命中
  -> 使用特殊模板的 node_type / display_name
否则 OCR 名称通过白名单与相似度检查
  -> 使用 OCR 对应的普通节点类型
否则空节点模板命中
  -> 判定为 empty
否则
  -> 判定为 null / Unknown
```

其中普通节点清单标记为 `ordinary_template_policy = metadata_only_ocr_primary`。普通节点 PNG 仍会加载，用于维护类型、显示名称和视觉尺寸元数据，但当前 `NodeDetector` 的普通节点语义主要由行 OCR 决定，不是逐个比较普通节点图标。特殊节点、空节点、当前位置和附加标记仍直接使用模板匹配。

其它独立判定包括：

- 当前人物：最高分 `current_marker` 模板命中后，归属到最近网格；
- 线人/流窜居民：`node_marker` 模板命中后，附加到最近节点，不替换节点本身类型；
- 明亮/灰暗：比较节点中心和外围环带的灰度差；
- 连线：走廊局部图送入 ONNX 模型，根据校准概率决定是否连接；
- 置信度：保留模板分数、OCR 分数、名称相似度、第二候选差距和证据来源。

## 六点二、MAA 是否包含图片素材

当前参考仓库包含实际 PNG 模板。地图识别 manifest 位于：

- `../MaaAssistantArknights-dev-v2/MaaAssistantArknights-dev-v2/resource/roguelike/BlackFlow/map_perception/templates/manifest.json`

图片由 manifest 的 `template_root` 指向：

- `../MaaAssistantArknights-dev-v2/MaaAssistantArknights-dev-v2/resource/template/Roguelike/BlackFlow/`

manifest 声明的 26 张地图识别图片在本地参考仓库中全部存在，包括 17 张普通节点、2 张附加标记、空节点、当前位置以及 5 张特殊节点模板。该 BlackFlow 模板目录当前共有 97 张 PNG，余下图片还用于页面识别、按钮、加工品和移动方式等任务流程。

这些图片是“识别模板”，不等同于适合直接展示的高清 UI 素材；分辨率主要针对模板匹配，例如普通节点约 50x40、附加标记约 25x25、空节点 18x18、当前位置 23x47、特殊节点约 67x66。LCB 可以研究其目录和接口形式，但在许可证和游戏素材使用范围确认前，不把这些 PNG 复制进项目或发行包。

## 七、连线识别

`EdgeDetector` 使用独立的 ONNX 模型 `BlackFlow_corridor_net`，不是简单依靠颜色阈值或直线检测。

处理步骤为：

1. 根据网格规则生成水平、垂直相邻格的候选边；
2. 按两个节点中心截取走廊局部区域，避开端点；
3. 按边方向透视变换到统一的 160x40 输入；
4. 执行 RGB 转换、0-255 缩放和 mean/std 标准化；
5. 批量执行 ONNX 推理，得到每条候选边的 logit；
6. 用 temperature 校准为概率，与配置阈值比较；
7. 输出 CNN 结果、校准概率、原始 logit、决策来源和最终连通状态。

模型只判断规则生成的候选相邻边，不负责任意拓扑生成。这样可以把模型输入固定化，也能用地图规则约束误识别范围。

## 八、连通性后处理

如果阈值判断导致图出现多个连通分量，MAA 会按预测概率从高到低检查跨分量候选边，用并查集补入概率最高的边，直到图连通。补入的边会显式标记：

- `forced_by_connectivity_constraint`；
- `decision_source = connectivity_constraint_cross_component_highest_cnn_score`。

这不是把推断边伪装成模型确定结果。上层可以对这类边降低信任、显示警告，或要求人工确认。

## 九、观察结果与状态机

`BlackFlowMapObservationSource` 将底层结果转换成业务观察对象，包含：

- observation ID、序列号、楼层和地图覆盖范围；
- 当前节点和当前人物模板分数；
- 节点列表、边列表及其置信度/来源；
- 行动力、识别耗时和 OCR/模板诊断信息；
- 图是否连通。

`BlackFlowSession` 再合并地图快照，更新楼层、当前位置、行动力、已访问节点和事实状态。跨楼层、地图变化、识别冲突或移动后不一致时，MAA 不静默接受，而是保留错误状态并等待重试或人工确认。

## 十、移动识别与确认

MAA 的“从哪到哪”不是只比较两张截图：

1. 先识别完整地图和当前位置；
2. 规划一个候选目标；
3. 点击目标后识别游戏内移动预览，包括可达性、行动力消耗和目标名称；
4. 创建待确认移动交易；
5. 执行确认并等待页面完成；
6. 再次截图识别；
7. 将实际落点、行动力和页面状态与交易预期 reconcile；
8. 不一致时报告 `post_move_mismatch`，不推进后续规则。

`BlackFlowMovementRecognition` 还会通过多个加工品/移动方式模板匹配当前可用移动类型，例如 Walk、M01、M02、M03 和 M05-M11，并选择最高分结果。

## 十一、为什么这种结构效率和稳定性较高

- 画布和楼层 profile 固定，减少动态搜索范围；
- 模板整图只匹配一次，网格查询复用分数图；
- OCR 只在行 ROI 执行，再按列归属，不对每格重复 OCR；
- 连线只处理规则产生的候选边，并批量 ONNX 推理；
- 模板、OCR 和 ONNX 模型由资源 manifest 驱动，可替换和热更新；
- 识别输出保留置信度、证据和耗时，失败时能定位是截图、模板、OCR、模型还是连通性约束的问题；
- 识别层和任务/规则层分离，低置信度时可以冻结状态，避免错误地图推动追猎者。

## 十二、对 LCB Assistant 的落地方式

LCB 当前是浏览器/Electron 地图模拟器，地图来自固定 JSON，玩家移动是手动点击，尚未接入真实截图。建议按以下边界逐步接入：

```text
FrameSource
  -> FrameNormalizer
  -> MapLocator / GridReconstructor
  -> NodeDetector
  -> EdgeDetector
  -> ObservationStabilizer
  -> PlayerMoveDetector
  -> SessionState
  -> HunterEngine
  -> UI / warning
```

第一阶段只接入静态图片输入，验证坐标、节点和连线 JSON；第二阶段加入连续帧稳定器；第三阶段再接入视频/直播帧源。识别 worker 应独立于 Electron UI，使用 C++/OpenCV/ONNX 负责高频计算，通过 JSON/IPC 发送 `MapObservation` 和 `PlayerMoveEvent`。追猎者只消费稳定观察，不直接读取图像。

建议的最小 `MapObservation` 字段：`floor`、`grid`、`nodes`、`edges`、`currentNode`、`coverage`、`confidence`、`evidence`、`capturedAt`、`diagnostics`。建议的 `PlayerMoveEvent` 字段：`from`、`to`、`path`、`cost`、`source`、`confidence`、`confirmed`。

识别失败、地图覆盖不完整、图不连通、当前位置不稳定或移动后 reconcile 失败时，LCB 应冻结追猎模拟并显示原因，而不是猜测玩家已经移动。

## 十三、参考源码索引

- `../MaaAssistantArknights-dev-v2/MaaAssistantArknights-dev-v2/src/MaaCore/Vision/Roguelike/BlackFlow/FrameNormalizer.h/.cpp`
- `../MaaAssistantArknights-dev-v2/MaaAssistantArknights-dev-v2/src/MaaCore/Vision/Roguelike/BlackFlow/GridReconstructor.h/.cpp`
- `../MaaAssistantArknights-dev-v2/MaaAssistantArknights-dev-v2/src/MaaCore/Vision/Roguelike/BlackFlow/RecognitionBridge.h/.cpp`
- `../MaaAssistantArknights-dev-v2/MaaAssistantArknights-dev-v2/src/MaaCore/Vision/Roguelike/BlackFlow/NodeDetector.h/.cpp`
- `../MaaAssistantArknights-dev-v2/MaaAssistantArknights-dev-v2/src/MaaCore/Vision/Roguelike/BlackFlow/EdgeDetector.h/.cpp`
- `../MaaAssistantArknights-dev-v2/MaaAssistantArknights-dev-v2/src/MaaCore/Task/Roguelike/BlackFlow/BlackFlowMapObservationSource.h/.cpp`
- `../MaaAssistantArknights-dev-v2/MaaAssistantArknights-dev-v2/src/MaaCore/Task/Roguelike/BlackFlow/BlackFlowMovementRecognition.h/.cpp`
- `../MaaAssistantArknights-dev-v2/MaaAssistantArknights-dev-v2/src/MaaCore/Task/Roguelike/BlackFlow/BlackFlowSession.cpp`
- `../MaaAssistantArknights-dev-v2/MaaAssistantArknights-dev-v2/resource/roguelike/BlackFlow/map_perception/edge.json`
- `../MaaAssistantArknights-dev-v2/MaaAssistantArknights-dev-v2/resource/roguelike/BlackFlow/map_perception/templates/manifest.json`

## 十四、边界与许可证

本文只提炼公开代码中的架构和算法事实，不复制 MAA 的源码、ONNX 模型、模板图片或游戏素材。真正接入时需要分别审核 MAA、模型、模板和游戏资源的许可证；LCB 的默认素材继续使用占位图，实际识别资源通过 `config/assets.json` 和独立资源目录注入。

## 十五、CTC 解码与节点文字复现实验

MAA 的 `OcrPackNcnn.cpp` 在读取 `keys.txt` 前先执行 `m_charset.emplace_back("<blank>")`，因此字典关系必须是 `[blank] + keys`。项目模型输出 6902 类，字典有 6901 行，类别 0 是 blank，类别 1 对应字典第 0 项。`recognition/native/paddleocr_recognizer.py` 已按此关系修复，并将贪心解码抽为 `ctc_greedy_decode()` 供回归测试。

节点文字实验复现了 MAA 的两种关键约束：固定 1280x720 画布上的网格种子，以及“按行检测文字框后归属到最近列”。同时加入固定节点小框分支作为对照。结果说明，在当前截图中最重要的不是进一步增加 ORB，而是先正确移除窗口标题栏并保证网格文字 ROI 对齐；对齐后的 Canny 边界裁剪 + PaddleOCR 显著优于合成图标模板。

正式接入时应保留 MAA 行级分支作为低调用次数的基础链路，再为低置信度节点调用小框边界裁剪分支。两个分支都必须返回 raw text、词表候选、margin 和来源；不能只返回强制 Top-1。
