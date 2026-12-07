# MAA 作战识别、干员定位与部署框架

本文补充 MAA 在普通作战和录像分析中的实现方式，重点回答“如何识别作战位置”和“如何把干员放到目标格”。参考代码位于外层 `../MaaAssistantArknights-dev-v2/`，LCB 不直接控制游戏，仅借鉴其识别、坐标和状态确认设计。

## 一、先区分两条路径

MAA 有两种容易混淆的能力：

1. **普通作战执行**：已知关卡地图和作业动作，主要使用关卡数据计算格子坐标；截图用于确认页面、部署栏和作战状态。
2. **作战录像分析**：从视频帧中检测战场上的干员血条/模型位置，再把检测框映射到逻辑格，生成作业或回放数据。

前者负责可靠地执行部署，后者负责从未知视频中反推出部署位置。它们都存在于 MAA，但不是同一套识别器。

## 二、普通作战如何得到地图格子位置

### 2.1 识别关卡名称

`RoguelikeBattleTaskPlugin::calc_stage_info` 进入作战后，先用 `RegionOCRer` 识别 `BattleStageName` 区域。识别到的名称会在 `TilePack` 中查询关卡地图数据；肉鸽主题还会尝试固定的关卡代码前缀。

如果关卡名称无法识别或找不到地图数据，MAA 不会继续盲目部署，而是报告 `StageInfoError`。

### 2.2 从关卡数据计算屏幕坐标

地图数据包含逻辑格坐标、地面/高台属性、地形类型和高度。`TilePack::calc_` 遍历关卡所有 tile，调用 `Map::TileCalc2::get_tile_screen_pos` 计算两套屏幕坐标：

- `normal_tile_info`：普通作战画面点击干员、技能和撤退的位置；
- `side_tile_info`：拖动部署干员时使用的坐标，处理视角/立绘覆盖差异。

每个 `TileInfo` 大致包含：

```text
逻辑坐标 (x, y)
屏幕坐标 (pos)
可部署类型（近战/远程/全部）
高度类型
地形类型（道路、禁止、传送入口等）
```

所以 MAA 的常规部署坐标是“关卡数据 + 相机偏移”的结果，不是从当前截图中重新检测每一个格子的中心。摄像机移动后，`BattleHelper::move_camera` 更新累计偏移，再重新执行 `TilePack::calc`。

关卡中存在多段地图时，MAA 会检查起点/终点投影是否超出窗口范围，设置 `has_multi_stages`，并使用对应的相机和按钮坐标。

## 三、作战页面和状态如何识别

`BattlefieldMatcher` 采用按需识别的对象集合 `ObjectOfInterest`，调用方只请求当前需要的字段：

- `flag`：是否仍在作战页面；
- `deployment`：识别底部待部署干员栏；
- `kills`：击杀数/总数；
- `costs`：当前部署费用；
- `speed_button`：是否存在加速按钮。

作战页面确认不是依赖一个大模型，而是多个廉价标志模板/像素规则：

- 暂停按钮或 `BattleOfficiallyBegin` 区域；
- 蓝色/红色生命值标志 `BattleHpFlag`；
- 击杀数标志 `BattleKillsFlag`；
- 费用左侧图标 `BattleCostFlag`。

这些标志都不存在时，MAA 将当前画面视为不在作战场景，避免把其它页面误当战斗画面。

击杀数和费用使用局部 OCR；若当前帧与上一帧的对应 ROI 模板匹配度很高，则命中缓存，不重复 OCR。击杀数还用上一轮总数修正 OCR 可能漏掉的 `/` 或末尾数字。

## 四、如何识别待部署干员

### 4.1 找到部署栏卡片

`BattlefieldMatcher::deployment_analyze` 在底部 ROI `[35, 588, 1245, 18]` 使用 `MultiMatcher` 匹配 `BattleOpersFlag`，一次得到多个干员卡片标志，再按水平位置排序。

对每个卡片，MAA 根据 `tasks.json` 中的 `rectMove` 派生多个子区域：

- 点击/拖动区域 `BattleOperClickRange`；
- 职业图标区域 `BattleOperRoleRange`；
- 可用状态区域 `BattleOperAvailable`；
- 再部署冷却条 `BattleOperCooling`；
- 干员头像区域 `BattleOperAvatar`；
- 部署费用区域 `BattleOperCost`。

### 4.2 先识别职业和状态

职业使用 `BestMatcher` 在 9 类职业模板中择优：先锋、近卫、重装、狙击、术师、医疗、辅助、特种和无人机。

可部署状态通过 HSV 的 V 通道平均亮度判断；冷却状态通过 HSV 颜色范围内的像素数量判断；费用使用数字 OCR。这样在尚未知道具体干员名称时，也能先知道该卡片属于什么职业、是否可用和需要多少费用。

### 4.3 识别具体干员名称

MAA 的名称识别采用分级策略：

1. 从之前帧的同职业干员头像缓存中匹配；
2. 失败后从全局 `AvatarCache` 中按职业匹配头像；
3. 仍无法确认时，点击该部署栏卡片打开详情页；
4. 用 `OperNameAnalyzer` 做二值化、首尾空白裁剪和左对齐 OCR；
5. 通过 `BattleData.is_name_invalid` 过滤无效名称；
6. 识别成功后把当前头像写回 `AvatarCache`，供下一帧复用。

详情页 OCR 失败时，MAA 会退回通用检测式 OCR；仍失败则保存调试图片并停止静默推断。点击详情页会使部署栏卡片位置发生变化，因此 MAA 还会用头像模板重新匹配并再次点击，取消选中状态。

## 五、MAA 如何执行部署

作业动作使用逻辑字段描述目标，而不是直接写死屏幕像素：

```text
Deploy
  role/name: 选择哪个干员
  location: 逻辑格 (x, y)
  direction: 部署朝向
```

`BattleHelper::deploy_oper` 的步骤是：

1. 在当前部署栏状态中按职业和名称找到干员卡片；
2. 在 `side_tile_info` 查找目标逻辑格；
3. 取目标格的屏幕坐标 `target_point`；
4. 从干员卡片中心拖动到目标格；
5. 如果指定朝向，再从目标格向上/下/左/右做第二次短拖动；
6. 等待部署动画完成；
7. 将 `OperNameTag -> Point` 写入内部 `m_battlefield_opers`，并将 `Point -> OperNameTag` 写入 `m_used_tiles`。

拖动时长根据卡片和目标格的屏幕距离计算，并受最小时长限制；部分客户端支持暂停部署时会暂时暂停，降低动画期间误操作概率。MAA 不依赖“拖完后看见干员就算成功”，而是等待、重新识别部署栏并更新内部状态。

## 六、已经部署的干员位置如何维护

普通作战执行中，MAA 通常通过自己的动作记录维护战场干员位置：

```text
m_battlefield_opers: (职业, 名称) -> 逻辑坐标
m_used_tiles: 逻辑坐标 -> (职业, 名称)
```

部署、撤退、再部署和替换都会更新这两个映射。技能、撤退等操作按逻辑坐标查询 `normal_tile_info` 后点击对应屏幕位置。

`update_deployment` 会周期性重新识别底部部署栏，用旧帧和头像缓存确认干员是否仍在待部署区、是否进入冷却，并移除已经上场的干员。它不是每帧从战场画面识别所有干员姓名。

这是一个很重要的工程取舍：已知作业动作时，使用确定的状态记录和地图几何比在动态特效中反复 OCR/检测更稳定、更快。

## 七、录像分析如何从画面反推干员位置

`CombatRecordRecognitionTask::detect_operators` 是另一条路径：

1. 每个视频片段抽取约 20 个采样帧；
2. 每帧缩放后交给 `BattlefieldDetector`；
3. `BattlefieldDetector` 使用 YOLOv8 ONNX 模型 `operators_det` 检测战场干员/血条框；
4. 将检测框按固定偏移修正；
5. 如果修正后的框包含某个 `normal_tile_info.pos`，就把该干员归属到对应逻辑格；
6. 对所有采样帧的“格子集合”取众数，消除动画、技能特效和遮挡造成的偶发误检。

录像分析只先得到“哪些格子有干员”，不直接从 YOLO 得到干员姓名。对新出现的格子，`BattlefieldClassifier` 在对应 tile 周围裁剪方向区域，使用 `deploy_direction_cls` 四分类模型识别上、下、左、右朝向，并同样通过多帧累积 logits 后取最高类别。

## 八、技能和动作确认

技能准备状态使用 `skill_ready_cls` ONNX 分类器，对每个已记录的逻辑格裁剪 64x64 区域，输出 ready/not-ready 等类别。即使模型判定可用，MAA 仍会点击干员格并检查技能界面；点击后发现未准备好会重试，连续失败后停止使用该技能。

所有动作都由 `BattleProcessTask` 编排：执行前等待条件，动作后等待页面变化，循环中限制截图频率，并持续检查是否还在战斗。部署、撤退、技能和加速都复用同一套状态与错误处理。

## 九、MAA 的图片、模型和配置资源

作战识别资源分为三类：

- 模板 PNG：作战标志、职业图标、按钮、技能状态等，位于参考仓库的 `resource/template/Battle/`；
- ONNX 模型：`operators_det`、`skill_ready_cls`、`deploy_direction_cls` 等，由 `OnnxSessions` 和资源加载器管理；
- JSON 任务配置：`resource/tasks/tasks.json` 中的 ROI、`rectMove`、阈值、颜色范围和动作延迟。

干员身份的头像模板有一部分来自资源包，另一部分会在识别成功后写入运行时 `AvatarCache`。因此不能简单理解为“每个干员都有一个固定 PNG 并逐个比对”；MAA 会优先利用当前会话已经确认过的头像。

## 十、对 LCB 的建议

LCB 是只读的外部辅助工具，不能照搬 MAA 的自动拖动流程。可以借鉴以下分层：

```text
FrameSource
  -> 页面/作战状态分类
  -> 地图几何与相机变换
  -> 战场目标/干员检测
  -> OCR/模板身份确认
  -> 连续帧稳定器
  -> BattlefieldObservation
  -> UI 标注与人工确认
```

建议的 `BattlefieldObservation` 至少包含：

- `stageId`、`cameraTransform`、`tiles`；
- `operators`：逻辑格、屏幕框、职业、名称、状态、置信度、证据；
- `deploymentSlots`：卡片位置、名称、费用、可用/CD 状态；
- `battleState`：是否在战斗、击杀数、总击杀数、当前费用；
- `diagnostics`：截图时间、模型版本、模板分数和失败原因。

对于黑流树海，第一阶段不需要识别战斗内部每个干员。更实际的范围是识别“进入追猎战/战斗结束/返回地图”等页面状态，并把战斗视为玩家自行处理的软性事件；只有未来要做战斗回放或战斗内辅助时，才引入 TilePack 类地图几何和 YOLO/模板识别。

## 十一、参考源码索引

- `../MaaAssistantArknights-dev-v2/MaaAssistantArknights-dev-v2/src/MaaCore/Vision/Battle/BattlefieldMatcher.h/.cpp`
- `../MaaAssistantArknights-dev-v2/MaaAssistantArknights-dev-v2/src/MaaCore/Vision/Battle/BattlefieldDetector.h/.cpp`
- `../MaaAssistantArknights-dev-v2/MaaAssistantArknights-dev-v2/src/MaaCore/Vision/Battle/BattlefieldClassifier.h/.cpp`
- `../MaaAssistantArknights-dev-v2/MaaAssistantArknights-dev-v2/src/MaaCore/Task/BattleHelper.h/.cpp`
- `../MaaAssistantArknights-dev-v2/MaaAssistantArknights-dev-v2/src/MaaCore/Task/Miscellaneous/BattleProcessTask.h/.cpp`
- `../MaaAssistantArknights-dev-v2/MaaAssistantArknights-dev-v2/src/MaaCore/Task/Roguelike/RoguelikeBattleTaskPlugin.cpp`
- `../MaaAssistantArknights-dev-v2/MaaAssistantArknights-dev-v2/src/MaaCore/Task/Experiment/CombatRecordRecognitionTask.cpp`
- `../MaaAssistantArknights-dev-v2/MaaAssistantArknights-dev-v2/src/MaaCore/Config/Miscellaneous/TilePack.cpp`
- `../MaaAssistantArknights-dev-v2/MaaAssistantArknights-dev-v2/resource/tasks/tasks.json`
- `../MaaAssistantArknights-dev-v2/MaaAssistantArknights-dev-v2/resource/template/Battle/`

## 十二、边界

本文只总结公开代码中的架构和算法事实，不复制 MAA 源码、ONNX 模型、模板图片或游戏素材。LCB 后续若使用识别模型或游戏内图片，需要单独审核许可证，并保持识别层只读、失败冻结和人工确认边界。
