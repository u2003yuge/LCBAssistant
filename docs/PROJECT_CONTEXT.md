# LCB Assistant 项目上下文

## 0.10.6 更新摘要

- `3f.md`、`4a_9.md`、`5e.md` 已转为 29/32/40 节点固定网格真值，玩家位置分别为 `f3-r5-c5`、`f4-r1-c4`、`f5-r5-c7`；`4a_9` 行动力为 7。
- 识别先按楼层限制构造，再展开完整网格；桌面侧车改为常驻 JSON Lines、模板跨帧缓存、最多 8 worker 并行；网页端 OpenCV.js 兼容绑定对象并显示真实耗时。
- 新增 `assets/recognition/player/` 指针素材和 `assets/enemies/proto|charger|jet/` 动画目录。追猎者规则通过 `visualStateForTurn()`/ `animationFor()` 声明喷气人起飞降落及冲锋官二阶段序列。

本文档是协作入口，记录当前实现、固定地图数据来源和后续识别边界。文档内路径均相对于 `LCB_Assistant/`。

## 用户目标

构建一个《明日方舟》“沉沦者的黑流树海”独立辅助工具。软件读取游戏、录屏或直播画面，识别玩家从哪个地图节点移动到哪个节点，并在外部界面绘制完整地图、模拟追猎者移动和发出软性预警。软件不直接控制玩家操作，玩家始终自行确认移动、追猎战和战斗。

## 当前交付切片

- `index.html`、`styles.css`、`app.js`：浏览器地图模拟器。
- `config/assets.json`、`assets/`：节点、出生点、背景、标记、玩家、追猎者和地图效果的素材清单；已接入外层 `../素材/节点_color/` 与 `../素材/背景/` 的英文命名 PNG，未配置的角色仍使用内置占位。
- `config/floor-recognition.json`、`config/node-recognition.json`：楼层标题和节点中文/图标语义模板；对应匹配器位于 `recognition/floor-matcher.mjs`、`recognition/node-matcher.mjs`。
- `config/map-constructions.json`：由 `../pre/template.csv` 转换出的 44 个固定构造。
- `config/special-maps.json`：特殊位置环境登记表，当前登记“误入奇境内 / 未萌生的摇篮”为待导入状态。
- `tools/import_map_templates.py`：可重复执行的 CSV 导入器。
- `desktop/main.cjs`、`package.json`、`tools/build_desktop.ps1`：Electron 桌面导出方案。
- `desktop/bin/lcb-orb-matcher.exe`：已构建的 Windows OpenCV ORB 侧车；发布包复制到 `resources/cv/`，终端用户无需安装 Python。
- `recognition/cv-node-matcher-contract.mjs`、`recognition/native/opencv_orb_matcher.py`：节点局部 ORB 模板复核契约与 OpenCV 实现；使用候选 ROI、Hamming BFMatcher 和 RANSAC 单应性验证。`tools/build_cv_sidecar.ps1` 可生成发布侧车，运行时/打包边界见 `docs/CV_TEMPLATE_MATCHING.md`。
- `tools/preview_server.py`、`tools/start_preview.ps1`：持续运行的本地测试画面服务。
- 支持 I-VI 层；I 层 3 个构造，II-V 层各 10 个，VI 层 1 个特殊构造。
- 六层正式名称为：玻利瓦尔肤层、甜美的伤口、血色空脉、受害者腐殖、卡德霍之颅、源流交汇处；“误入奇境内”不是普通楼层，内部地图名称为“未萌生的摇篮”。
- 普通楼层背景使用 `assets/backgrounds/background/rogue_6_map_1.png` 至 `rogue_6_map_6.png`；`rogue_6_map_0.png` 预留给“误入奇境内 / 未萌生的摇篮”。
- 每个构造绘制有效节点和去重后的无向连线；从数据中的起点生成玩家，从图距离最远节点生成一个追猎者实体，类型可切换。
- 玩家点击任意可达节点后沿最短路移动；一次点击无论经过多少节点都只消耗 1 点行动力，原地再次点击不消耗行动力。普通追猎者随后前进一格；C-2 模式保留一次完整最短路移动，玩家完成两次移动行动后 C-2 前进一格；追上和临近状态显示在界面和事件记录中。

## 正式节点语义与追猎者变体（2026-08-31）

- 调试节点名称来自 `../black-flow-route-planner/data/knowledge/black-flow-rules.v0.1.json`，包含不期而遇、作战、紧急作战、诡意行商、秘境行商、羽瞰点、“居民”据点、先行一步、命运所指和曲折密道；固定地图原始类型编码不变，名称只作为会话层覆盖。
- 地图绘制边距收紧，节点在同一 SVG 视口中更密集；调试标记使用符号和正式名称显示，未复制外部网站的未审查图片素材。
- 节点素材显示槽位已按背景与 260×260 节点原图的视觉比例放大：普通节点/出生点约 120、终点约 140、调试标记约 76、悬停预览约 84（SVG 逻辑单位）。林间空地使用 `icon_empty$0.png`，但不绘制路线圆环、调试圆圈或额外底板；标签、路线环和封印提示随图标尺寸动态偏移；这些只影响渲染，不影响地图坐标和规则计算。
- 调试标记不再绘制大面积黑色不透明底圈；固定“险路恶敌”节点使用 Boss 图标 `battleBossCadejo`，调试面板的“作战”标记仍使用普通作战图标。
- 曲折密道始终由两个端点组成，端点自动互相传送；端点不能与其它调试节点共用，也不能被多个密道重复占用。关系只存在于当前构造会话，不写回固定地图。
- 随机调试生成是替换式操作：清理上一次随机标记和旧密道，保留手动投放的非密道标记；随后将约 80% 的空地生成正式语义节点，并且只建立一对曲折密道端点。
- 当前提供多种可切换的追猎者规则，但同一时间只有一个主动本体：猎犬 proto（每次 1 格）、无阻冲锋官 B-1（按回合逐渐加速，最多 3 格）、最后的骑士 B-8（真正按马走日跳跃，每回合 1 次）和震风虫 B-2（随机 0～4 格），以及需求文档中 C/B/A/S 追猎者。C-2 的应用层回合比例为玩家完成 2 次移动行动、追猎者推进 1 回合；一次玩家行动可以沿最短路经过多个节点，但禁行判断只看最终落点（含密道传送后的最终落点），追猎者记忆记录其走过的节点，C-2 自身不受该限制。
- 追猎者实现位于 `hunters/`：`HunterBase.mjs` 定义生命周期和步数接口，四个 `.mjs` 文件分别继承它，`index.mjs` 提供定义表和工厂。追猎者到达曲折密道端点时会立即传送，并在同一回合继续剩余步数。
- 追猎者寻路使用包含曲折密道传送边的 BFS；因此密道会作为实际候选捷径参与最短路计算，而不是仅在普通路线抵达端点后被动触发。
- 追猎者回合采用命令协议：应用层构造 `turn/player/hunter/nodes/edges/twistedLinks/mapEffects/playerItems/path/moveBudget` 上下文，调用追猎者的 `move(context)` 与 `attack(context)`，再解析 `move`、`attack`、`effect`、`use-item` 等指令。规则类只提出意图，应用层统一摆放棋子和施加地图效果。
- `move` 支持 `path`、`cardinal`、`adjacent8`、`random-global` 等模式扩展；`ignorePath` 可表达加工品或特殊能力造成的越路移动。当前内置规则仍使用路径模式，复杂规则按 C-1 至 S 逐类实现。
- 已加入 `JetHunter.mjs` 的 C-1 喷气人示例：奇数回合沿网格走一步，偶数回合从当前节点的上、下、左、右及四个斜角八邻格中选择目标并忽略道路，仍通过统一 `move` 指令执行；这里的“八格”不是八个网格单位。
- 追猎上下文额外提供 `lineDistances`，由包含曲折密道的 BFS 从玩家位置反向计算；特殊移动选择候选点时必须优先最小化该沿线距离，坐标距离只用于平局。
- 地图节点悬停约 500ms 会把该节点作为“假设玩家落点”重新构造追猎上下文，并按应用层相同的指令顺序完整模拟当前回合，显示闪烁的怪物最终落点；多格移动（如冲锋官）不会只显示第一格。模拟同时遵循 `command.from` 校验和曲折密道传送；“显示怪物追逐路径”调试开关默认关闭，开启后才绘制实际玩家位置对应的预测路线。
- 调试工具另有“显示悬停预期追逐路径”开关，默认关闭；开启后会绘制从当前追猎者到悬停假设玩家位置的 BFS 路径，便于核对最短路和曲折密道捷径。
- 执行批量移动命令时会校验 `command.from`，密道传送后自动跳过已失效的旧路径指令，避免追猎者位置反弹。
- SVG 图层将玩家和当前追猎者作为最终 `actor-layer` 覆盖层绘制，始终位于节点、路线和调试标记之上；节点本身仍保留底层状态样式。
- 悬停与移动回归：悬停只更新预判图层，干员视频 DOM 不会被替换；节点保持 CSS 放大直到 `mouseleave`。点击可达节点时，`requestAnimationFrame` 会连续更新玩家 SVG 图层坐标，抵达后撤销按钮恢复玩家、行动力、追猎者与地图效果快照。左移时干员视频使用水平镜像，右移和垂直移动使用默认朝向；规则状态在动画结束前不会切换。
- CV 发布验证：`desktop/bin/lcb-orb-matcher.exe` 使用 OpenCV 4.10.0 打包，算法为 ORB + BFMatcher(Hamming) + Lowe ratio + RANSAC `findHomography`；`release/win-unpacked/resources/cv/` 已验证侧车和 30 个节点模板存在。网页预览同时加载项目内 `assets/vendor/opencv.js`，在支持 ORB 的浏览器中使用 `browser-wasm` 执行同一流程；能力或资源缺失时明确显示 Canvas 回退及原因。

## 调试标记与曲折密道

- 右侧“调试工具”面板提供十类正式语义会话标记：不期而遇、作战、紧急作战、诡意行商、秘境行商、羽瞰点、“居民”据点、先行一步、命运所指和曲折密道。
- 标记可以从面板拖到地图，也可以先点击类型再点击地图空地；标记只覆盖当前构造的显示层，不修改 `config/map-constructions.json` 中的固定节点和连线。
- “随机生成测试节点”每次只从当前构造的非出生 `empty` 节点中选择，按约 80% 空地生成正式语义节点，并只保留一对曲折密道端点；已被标记的空地不会重复使用，固定节点和出生节点不会被覆盖。手动标记或密道端点选择出生节点时也会被拒绝。
- “清除调试标记”只清理当前构造的会话标记；切换构造时也会清理该构造的临时标记和密道。
- “新建曲折密道”进入两点选择模式，选择同一构造内的两个地图节点后建立双向传送关系。玩家抵达任一端点会自动在模拟状态中传送到另一端，并写入事件记录；追猎者随后依据传送后的玩家位置重新计算最短路径。
- 曲折密道目前是单构造内的软性模拟关系，不改变原始地图边集合，也不跨楼层；它只用于路线规划和追猎规则调试。

## 素材接口与替换边界

- 曲折密道的正式素材键为 `door`（`icon_door$0.png`），应急助力为 `employ`（`icon_employ.png`）。三层险路恶敌使用三个 mid-boss 素材稳定选图，五层固定 Cadejo，六层固定 Shchmr；实际 ORB 模板命中可以覆盖楼层默认选择。
- `nodes.playerFocus` 指向 `icon_empty_node_focus_view$0.png`，仅作为当前位置识别模板，不参与地图节点绘制。当前位置由白色玩家轮廓、固定网格邻近关系和该模板的 ORB/RANSAC 结果共同确认；同步时优先使用固定节点 ID，不能重复变换已归一化坐标。

### 实托邦范围效果（2026-09-01）

- 调试工具可设置实托邦难度 N0-N20，并选择一个地图节点作为中心。N0-N11 的影响范围为节点网格欧氏距离 `<=2`，N12 及以上为 `<=3`；范围是会话状态，不会改写固定构造或向游戏发送操作。
- 希望的沃土是识别侧的特殊规则：没有可见核心，以空节点为隐含中心，N0-N11 使用曼哈顿距离 `<=2`，N12+ 使用曼哈顿距离 `<=3`；隐含中心不写入核心状态。
- `assets/area_tiles_128/weather_eye_main.png` 用作中心图标，`area_tile_0.png` 至 `area_tile_15.png` 按受影响网格的上下右左邻接掩码绘制边界切片。地图节点稀疏时仍保留半透明单元底色，保证范围边界可读。
- 实托邦的最小绘制单位是四个相邻节点围成的方格，不覆盖任何节点图标。`centerNodeId` 代表中心方格的左上锚点；完整素材位置、编号含义和边界掩码见 `docs/WEATHER_EYE.md`。
- `window.LCBArea` 暴露 `get()`、`radius()` 和 `isAffected(node)` 接口，方便识别同步、Hunter 规则和后续素材替换复用同一范围判定。
- 玩家所在位置继续绘制其原本的空地节点贴图，干员动画在最终 actor 图层位于节点中心略上方；出生点也不再套用 `icon_empty_node_focus_view`，避免与当前位置混淆；调试标记使用与正式节点一致的图标槽位尺寸。

- `config/assets.json` 是运行时素材清单，按 `backgrounds`、`nodes`、`markers`、`actors` 和 `effects` 分组；路径均相对于 `assets/`，不允许依赖外部绝对路径。
- `app.js` 暴露 `window.LCBAssets`，提供 `manifest()`、`definition(section, key)` 和 `url(section, key)`，供后续素材预览、识别适配器或桌面壳查询当前清单。
- `app.js` 同时暴露 `window.LCBRecognition` 的 `analyze`、`matchFloorTitle`、`matchNodeName` 接口，桌面 OCR/原生识别桥接可复用相同契约。
- 地图背景、固定节点、出生点、调试节点、玩家、各追猎者、悬停预览和封印效果均有独立槽位。追猎者支持按 `hunter.<id>` 覆盖，并可回退到 `hunter.default`。
- 清单条目的 `path` 为空时，渲染层回退到现有 SVG/CSS 图形和字符，不会因素材缺失阻塞会话；加入素材只需放入 `assets/` 分类目录并修改清单。
- `assets/README.md` 记录目录结构、推荐尺寸和授权要求。当前已纳入用户提供的 `../素材/节点_color/` 与 `../素材/背景/` PNG；这些素材的发行授权仍需在正式发布前确认。

## 固定地图编码

来源：`../pre/template.csv`，其格式沿用 `../pre/blackflow.py`。

- CSV 按楼层行区块和构造列区块组织，每个区块大小 16×16。
- 构造头部为例如 `3a,5,6`，分别表示构造 ID、玩家起点行、玩家起点列。
- 节点值是 8 位二进制压缩到整数：高四位为节点类型，低四位为连线。
- 类型：`0` 不存在，`1` 林间空地，`2` 险路尽头，`3` 险路恶敌。
- 连线低位：`8` 向下，`4` 向左，`2` 向右，`1` 向上。
- 原始楼层形状：I `3×5`、II `4×5`、III `5×7`、IV `5×8`、V `5×10`、VI `5×6`。`5a` 在原脚本中按 `5×9` 有效区域处理，导入器保留该兼容规则。

## 追猎模拟约定

当前规则名为 `linear_shortest_path` 的最小切片：追猎者沿图上从当前位置到玩家的 BFS 最短路前进一步。玩家一次点击可以选择任意可达节点，行动力按路径长度扣除；一次确认事件只推进追猎者一格。不可达节点不改变状态。追猎者与玩家同点时显示“追猎触发”，软件只提示，不自动进入战斗。

## 参考资料与边界

- `../BlackFlow`：MaaFramework + Python/OpenCV/ONNX 的识别原型。
- `../black-flow-route-planner`：独立路线规划器，包含屏幕规范化、圆形节点检测、网格拟合、道路重建、JSON/PNG 诊断和只读人工确认流程。
- `../MaaAssistantArknights-dev-v2`：可对比 `FrameNormalizer`、`GridReconstructor`、`RecognitionBridge`、`NodeDetector`、`EdgeDetector` 的高效 C++ 分层。
- `docs/MAA_RECOGNITION.md`：MAA 黑流树海识别调用链、模板/OCR/ONNX 细节，以及 LCB 的接入建议。
- `docs/MAA_COMBAT_RECOGNITION.md`：MAA 普通作战、战场干员识别、逻辑格坐标计算和部署动作分析。
- `../需求.md`、`../BLACKFLOW_CONTEXT.md`：用户需求和外部资料整理。
- 路标档案馆页面：`https://www.lubiao.wiki/tools/blackstream-route`，用于地图规划界面和固定构造导航的交互参考。

识别层已接入本项目：`recognition/` 使用浏览器 Canvas 分析导入截图，入口先由 `frame-normalizer.mjs` 统一到 `1280×720` 游戏逻辑画布。界面支持自动 16:9 裁切、原始画面以及在直播/带边框画面中拖动框选游戏区域；识别会显示玩家高亮、行动力、彩色图标与空地圆点锚点、加工品槽位和构造候选及置信度。楼层标题模板已经配置，顶部标题由 `recognition/ocr-adapter.mjs` 注入 OCR 结果；主界面不再依赖手工标题输入。节点语义先以色相模板候选，再以中文节点词表交叉验证；`fixed-grid-recognizer.mjs` 会按候选构造展开完整节点、连线和屏幕坐标，保留观测与推断标记。识别控制台提供“同步候选到上方地图”按钮：用户确认最高候选后，应用对应固定构造，并一次性同步全部节点类型/名称/位置、玩家节点和行动力；低置信度结果仍不会自动应用。运行时不读取示例图片文件名、Markdown 标注、样本数据库或浏览器存储；示例只由 `recognition/evaluation/blind-evaluator.mjs` 在测试侧读取。Electron 桌面壳可由用户选择一个程序窗口并按设定间隔只读截图；`observation-stabilizer.mjs` 会要求连续 3 帧的玩家、行动力、构造和节点密度相容，未稳定帧不会进入后续会话更新。该阶段绝不自动产生 `PlayerMoveEvent` 或控制任何输入。完整边界、算法限制与 MAA 对照见 `docs/RECOGNITION_PROTOTYPE.md`。
识别控制台的工作模式为互斥的 `manual`（手动控制）、`screenshot`（截图读取）和 `auto`（Electron 窗口自动监控）。`floor=unknown` 的含义是缺少楼层标题 OCR/模板，不是地图没有楼层；`coloredNodes` 偏少只反映当前帧彩色连通域候选不足，可能由裁切、缩放、遮挡或压缩造成，空地锚点必须单独统计。界面会把这两类原因直接写入诊断说明，避免把候选数量误读为最终地图事实。

### 节点局部 CV 复核（2026-09-02）

- 识别阶段先用 Canvas/固定网格提出节点候选，再对有限 ROI 执行 ORB 局部检索；模板只允许来自 `assets/nodes/node_color/` 的相对路径。ORB 特征、Hamming BFMatcher、Lowe 比率筛选、RANSAC 和 `findHomography` 在 `recognition/native/opencv_orb_matcher.py` 中实现，模板描述子每帧只计算一次。
- Electron 主进程验证图像、模板路径和 ROI 上限，预加载桥接只暴露 `matchNodeTemplates()`；渲染页面不能借此读取任意文件或控制输入。每次识别在控制台显示端到端和模板阶段用时。
- 桌面版优先使用受控 OpenCV sidecar，网页端使用本地 OpenCV.js WebAssembly，不依赖 CDN 或终端用户 Python。两端都限制节点 ROI 数量并缓存模板描述子；不可用时才回退 Canvas。
- 当前允许扩展其它算法，但只能以独立适配器提交证据。新增 `recognition/browser-ncc-matcher.mjs`，网页和桌面入口会与 ORB 并行执行 NCC 辅助匹配；结果带有方法来源和耗时，不能绕过融合层直接覆盖语义。

### 干员交互（2026-09-01）

- 节点点击会立即中止特殊待机并播放 `move`；干员以按画面距离计算的线性速度移动，落点后才更新规则位置、行动力、密道与追猎者。sit/sleep 姿态保持 8-10 秒，relax 状态 6 秒后才再次挑选闲置特殊动作。
- 干员移动由兼容 SVG 的 `requestAnimationFrame` 坐标插值实现，不将浏览器原生 `Element.animate()` 作为唯一机制。这样在 Electron、浏览器预览和嵌入式环境中都能观察到实际行走过程；当目标在左侧时，视频以 `scaleX(-1)` 镜像展示左向朝向。
- 节点悬停的视觉反馈为图标 10% 放大；悬停只触发追猎预判，不会改写或隐藏干员图层。

## 打包与持续测试

正式桌面包采用 Electron + electron-builder。Electron 主进程在随机本地端口启动只读静态服务，再加载 `index.html`，这样 `config/map-constructions.json` 在开发和打包环境都通过 HTTP 相对路径读取。发布流程参考 Maa：按目标架构构建，程序与资源一起进入完整包，包名带版本和架构，发布目录生成校验/更新元数据；调试符号未来可单独归档，增量 OTA 暂不实现。当前输出 Windows portable 和 NSIS 安装包到 `release/`，两者分别使用 `-portable` 与 `-setup` 后缀避免产物覆盖；`release/` 不纳入版本控制。0.9.8 的两个可分发文件分别为 `release/LCB-Assistant-0.9.8-win-x64-portable.exe` 和 `release/LCB-Assistant-0.9.8-win-x64-setup.exe`。

与 Maa 原生 CMake/.NET 打包的差异：LCB 的界面是 HTML/CSS/JavaScript，Electron 自带运行时，因此不需要 `cmake --install`、`dotnet publish` 或 `windeployqt`。相同点是保持扁平资源布局、可复制的完整包、明确版本/架构命名和发布校验信息；未来接入本地识别组件时，再增加按架构构建的原生运行时目录。

测试画面通过 `tools/start_preview.ps1` 保持前台服务，默认地址为 `http://127.0.0.1:4173/`。服务退出只会在用户关闭窗口或发送终止信号后发生；正式桌面包无需该服务。

当前位置显示层现在支持 `config/assets.json` 的 `operators` 清单：每个干员目录可独立放置头像和七类 WebM 动画，界面选择框会自动读取清单。玩家移动、点击和长时间停滞由前端状态机映射到 `move`、`interact`、`relax`、`sit`、`sleep`、`special`，不向游戏发送任何输入。`3j_8.png`、`3j_11.png` 是慢速识别的校准夹具，包含行动力、实托邦中心和逐节点中文名称，用来约束固定构造识别，避免直播压缩或窗口边框造成的误判。

## 协作规则

实现仅放在 `LCB_Assistant/`，参考下载放在其外层。每次重大更新都要同步更新本文件或 `PROJECT_PLAN.md`、`CHANGELOG.md`，运行相关测试，检查相对路径，提交并推送远端。不得把游戏素材、私有截图或未审查许可证的模型复制进项目。
# 迭代 60 补充

本轮识别优化及真实复测记录见 `docs/ACCURACY_REPORT.md`。当前仍未达到 100%：3j_8 在无 OCR adapter 的浏览器路径上被错误排名为 4i，行动力识别为 3 而画面为 7，严格准确率因此不能报为通过。后续所有准确率均须来自随机改名盲测或人工独立复核，运行时不得读取样本文件名、标注或记忆库。
# 迭代 61 补充

本轮新增背景像素指纹楼层辅助识别和逐行/列占用构造评分。背景分数在 `3j_8` 上最大间隔仅约 0.01，已通过门控拒绝低置信度覆盖；当前识别准确率仍未达到 100%，后续应优先接入可运行 OCR 与数字模板，而不是继续扩大低置信度视觉猜测。
