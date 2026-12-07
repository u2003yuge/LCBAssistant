# 维护者索引

新会话先读 [系统架构与开发入口](ARCHITECTURE.md)，再读对应组件文档。规则真值以实现、配置和测试为准，审计记录与历史计划不覆盖当前代码。

## 组件地图

| 要改什么 | 先看 | 实现入口 | 回归入口 |
| --- | --- | --- | --- |
| 玩家 UI、地图交互、回合编排 | [系统架构](ARCHITECTURE.md) | `app.js`、`index.html`、`styles.css` | `tests/` 中对应领域测试 |
| 追猎者规则或移动 | [追猎者模块](HUNTER_MODULES.md) | `hunters/index.mjs`、`hunters/*.mjs`、`config/hunter.json` | `tests/test_advanced_hunters.mjs`、`test_roster_season_rules.mjs` |
| 加工品移动规则 | [加工品移动核对](ARTIFACT_MOVEMENT_AUDIT.md) | `hunters/artifact-movement.mjs`、`hunters/artifact-random.mjs` | `tests/test_artifact_movement.mjs`、`test_hunter_artifact_rules.mjs` |
| 地图特效 | [地图特效协议](MAP_EFFECT_SYSTEM.md) | `effects/`、`app.js` 的图层编排、`config/assets.json` | `tests/` 对应特效测试 |
| 地雷、图腾、闪光弹、水炮 | [玩家反制道具](PLAYER_COUNTERMEASURES.md) | `player-countermeasures.mjs`、`effects/counter-*.mjs`、`app.js` | `tests/test_player_countermeasures.mjs` |
| 截图与窗口同步 | [识别入口](../recognition/README.md) | `recognition/`、`desktop/main.cjs`、`desktop/preload.cjs` | `tests/test_web_recognition_api.mjs`、`tools/smoke-window-snapshot.mjs` |
| 地图控制台指令 | [控制台](COMMAND_CONSOLE.md) | `commands/map-command-system.mjs`、`app.js` | `tests/test_sample_regressions.mjs` |
| 打包体积与素材 | [系统架构](ARCHITECTURE.md#打包与素材) | `electron-builder.config.cjs`、`config/assets.json` | `tests/test_package_resources.mjs` |
| 运行配置 | [配置索引](../config/README.md) | `config/` | `tests/test_package_resources.mjs` |
| 测试结构 | [测试索引](../tests/README.md) | `tests/` | `npm test` |
| 开发工具 | [工具索引](../tools/README.md) | `tools/` | 对应工具脚本 |
| 内置素材 | [素材约定](../assets/README.md) | `assets/`、`config/assets.json` | `tests/test_package_resources.mjs` |

## 维护原则

- 不从历史 changelog、试验报告或素材文件名推断当前运行规则。
- 延用已有运行入口和状态结构。先找现有纯逻辑模块，只有共享行为存在时才抽公共代码。
- 发布素材由资产清单和界面静态资源引用决定。原始素材留在工作树，未引用资源不进入发行文件。
- 组件改动先运行直接相关测试；跨模块或打包清单改动运行 `npm test`。
- 不将玩家版使用说明混进开发组件文档。稳定接口写在本目录专题文档，实验数据放在 `recognition/experiments/`。
