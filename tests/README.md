# 自动测试导航

运行全部 Node 测试：`npm test`。测试驱动脚本为 `tools/run-tests.mjs`。

| 领域 | 主要测试 |
| --- | --- |
| 追猎规则 | `test_advanced_hunters.mjs`、`test_roster_season_rules.mjs`、`test_hunter_preparation.mjs` |
| 地图和辅助地图 | `test_map_layer_runtime.mjs`、`test_floor_transition.mjs`、`test_death_will_symmetry.mjs` |
| 玩家道具 | `test_player_countermeasures.mjs`、`test_artifact_movement.mjs`、`test_hunter_artifact_rules.mjs` |
| 识别 | `test_web_recognition_api.mjs`、`test_fixed_grid_recognizer.mjs`、`test_node_semantics.mjs` |
| 发布内容 | `test_package_resources.mjs` |
| UI 和持久化 | `test_save_slots.mjs`、`test_hunter_preparation.mjs`、`test_artifact_choice_ui.mjs` |

按单个问题优先运行对应领域测试。浏览器端到端脚本放在 `tools/smoke-*.mjs`，窗口同步等需要本地服务的脚本会在文件头说明前置条件。
