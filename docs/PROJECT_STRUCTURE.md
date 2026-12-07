# 项目目录与代码功能说明

从[维护者索引](README.md)按功能定位实现和回归项。本页记录目录职责；实时打包素材选择规则见[系统架构](ARCHITECTURE.md#打包与素材)。

| 子系统 | 入口和数据 | 改动后的复验 |
| --- | --- | --- |
| 界面、指引与快捷键 | index.html、styles.css、ui/field-guide.css、ui/shortcuts.mjs。app.js 连接用户操作和状态 | tools/qa/smoke-field-guide.mjs |
| 追猎规则与动作 | hunters/、config/hunter.json、config/assets.json | [模块接口](HUNTER_MODULES.md)、[逐角色审计](HUNTER_ANIMATION_AUDIT.md) |
| 地图、图层与特效 | map-layer-layout.mjs、map-layer-runtime.mjs、effects/ 和 config/ 中的构造 | npm test |
| 截图与窗口识别 | recognition/、desktop/preload.cjs、desktop/main.cjs、tools/preview_server.py。连接窗口后由「立即同步」触发单帧读取和位置更新 | tools/smoke-window-snapshot.mjs、tools/smoke-ember-captures.mjs |
| 用户动画 | ui/operator-encoder.mjs、operator-asset-store.mjs、desktop/user-assets.cjs。内置素材在 assets/，新增素材进入用户档案或 IndexedDB | [导入和描边](ASSET_OUTLINE_PROCESSOR.md) |
| 命令 | commands/ 和 app.js 内的分发器，UI 与控制台共用 | [命令示例](COMMAND_CONSOLE.md) |
| 发行 | electron-builder.config.cjs 通过 tools/packaging/asset-paths.cjs 合并资产清单、界面静态引用和动态道具文件 | tests/test_package_resources.mjs |

识别的当前入口见[识别目录说明](../recognition/README.md)。`docs/recognition/experiments/` 是历史研究资料，不是当前运行时规格。测试和可再生评测分置 `tests/`、`tools/` 与 `outputs/`。

本页所有路径均相对于 `LCB_Assistant/` 项目根目录。

## 资源与恢复

- 当前运行媒体以 config/assets.json 的 path 为准。原始录制与历史生成素材保留在工作树，发行构建仅拣选有引用的媒体。
- tools/packaging/archive-unused-outlines.py 默认只列出清单外的旧描边版本。加 --apply 会先按项目相对路径归档，并逐文件核对 SHA-256 后才移出素材目录。需要复现实验时，可从 outputs/archived-assets 对应 ZIP 单独还原所需版本。
- 发行目录用 tools/packaging/zip-edition.py 压缩。脚本读回并校验每项后才替换交付 ZIP。旧 ASAR 备份位于发行目录旁的 previous-archives，用户导入内容保存在个人档案。

## 顶层文件

- `index.html`：网页界面结构、地图舞台、识别控制台和调试面板。
- `styles.css`：响应式布局、地图节点、角色图层、动画过渡和识别面板样式。
- `app.js`：应用状态与交互编排。负责地图绘制、玩家移动、追猎回合、动画切换、截图/监控识别和结果同步。
- `package.json`：测试、预览、桌面打包和 OpenCV sidecar 构建脚本。

## `assets/`

静态素材与运行时资源，路径由 `config/assets.json` 暴露，便于替换而无需修改界面代码。

- `assets/backgrounds/background/`：1–6 层及奇境内背景。
- `assets/nodes/node_color/`：游戏内彩色节点图标，既用于地图展示，也可作为识别模板。
- `assets/recognition/maa/blackflow/`：从 MAA BlackFlow 整理的紧凑模板，用于固定 ROI 匹配。
- `assets/recognition/player/`：当前位置指针和玩家局部识别素材。
- `assets/operators/`：干员头像与 default/interact/move/relax/sit/sleep/special 动画。
- `assets/enemies/`：猎犬、无阻冲锋官、喷气人等追猎者头像与阶段动画。
- `assets/area_tiles_128/`：实托邦中心和四节点间区域贴图。
- `assets/recognition/ocr/maa/`：MAA PaddleOCR 检测/识别模型及字符表。

## `config/`

- `map-constructions.json`：黑流树海有限地图构造、节点坐标和连线。
- `node-recognition.json`：节点中文名称、别名、语义类型、颜色范围和素材键。
- `floor-recognition.json`：楼层标题、罗马数字和楼层名称模板。
- `assets.json`：背景、节点、角色、加工品、OCR 和区域特效的素材清单。
- `artifact-recognition.json`：加工品识别区域与 M 编号映射。
- `special-maps.json`：奇境内等特殊地图配置。
- `recognition-profiles.json`：识别模式和阈值配置。

## `recognition/`

识别链路保持“像素输入 → 独立证据 → 融合输出”，不读取样本文件名、标注 Markdown、浏览器存储或记忆库。

- `blackflow-recognizer.mjs`：主识别器，完成画面归一化、彩色/暗节点候选、玩家/行动力检测、构造候选和固定网格展开。
- `construction-matcher.mjs`：有限构造的几何、占用、行列和语义候选排序。
- `fixed-grid-recognizer.mjs`：将选定构造展开为稳定节点 ID 与 ROI。
- `node-matcher.mjs`：颜色、中文名称和证据冲突融合。
- `icon-template-matcher.mjs`：浏览器/Node 通用的归一化图标与 MAA 模板匹配。
- `browser-maa-template-matcher.mjs`：浏览器端 MAA 模板链路，同时支持 `node_color` 素材。
- `browser-orb-matcher.mjs`、`browser-ncc-matcher.mjs`：OpenCV.js ORB 和 Canvas NCC 辅助证据。
- `native/maa_template_matcher.py`：桌面 OpenCV sidecar；固定 ROI、alpha 掩码和线程池匹配。
- `native/opencv_orb_matcher.py`：ORB + BFMatcher + Lowe ratio + RANSAC `findHomography`。
- `native/paddleocr_recognizer.py`、`ocr-adapter.mjs`：MAA PaddleOCR 桥接和可替换 OCR 接口。
- `../docs/FAST_NODE_OCR_ARCHITECTURE.md`：固定网格节点文字的批量级联、空白预筛、性能消融和评测边界。
- `pipeline/recognition-pipeline.mjs`：可替换的并行识别 stage 管线和算法诊断。
- `evaluation/blind-evaluator.mjs`：仅测试侧的盲测统计，不参与运行时推理。

## `hunters/`

追猎者规则模块。详见 [HUNTER_MODULES.md](HUNTER_MODULES.md)。每个追猎者独立继承 `HunterBase`，通过 `index.mjs` 注册，返回声明式 `move`/`attack` 指令。

## `desktop/`

Electron 主进程、窗口捕获、OCR/CV sidecar 管理和打包辅助。桌面版只读监控用户选择的程序窗口，不向游戏发送输入。

## `tools/`

- `run-tests.mjs`：统一运行 JavaScript 测试。
- `run-blind-eval-node.mjs`：Node 无头盲测入口。
- `evaluate-fast-node-ocr.py`：构造正确条件下的节点 OCR 准确率与热态时延评测。
- `evaluate-node-ink-prefilter.py`：节点文字存在性预筛的特征分布和零漏检检查。
- `run-blind-eval.mjs`：Electron 盲测入口。
- `build_cv_sidecar.ps1`、`build_desktop.ps1`：构建 OpenCV/OCR sidecar 和桌面程序。
- `preview_server.py`、`start_preview.ps1`：网页预览服务。

## `tests/`

覆盖地图目录、构造匹配、固定网格、识别契约、OCR、追猎规则、动画阶段和素材映射。新增功能应优先增加无 DOM 的纯逻辑测试，再进行网页手工回归。

## `docs/`

项目说明、设计计划、识别算法、MAA 学习记录、素材描述、实托邦规则、准确率报告和更新记录。功能变更写入 `CHANGELOG.md`；实测数字写入 `ACCURACY_REPORT.md`；稳定的模块接口写入对应专题文档。

## 推荐修改顺序

1. 先更新配置或独立模块，避免把规则写进 `app.js`。
2. 为纯逻辑增加测试。
3. 在网页调试面板验证地图、动画和识别结果。
4. 运行 `npm test` 与相关盲测。
5. 更新 `docs/`，确认重大更新后再提交和推送。
