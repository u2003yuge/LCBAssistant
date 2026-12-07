# 运行配置入口

- `assets.json` 是图片、动画、音效、角色头像及地图背景的逻辑资源清单。文件资源必须存在于 `assets/`，桌面包只会选入清单或界面显式引用的路径。
- `map-constructions.json` 是固定地图拓扑、起点和道路。
- `side-constructions.json`、`treehole-constructions.json` 定义辅助地图拓扑。
- `hunter.json` 存追猎者可编辑文案、显示名和排除列表；规则实现位于 `hunters/`。
- `hunter-rates.json`、`hunter-artifact-rates.json`、`gacha.json` 管楼层概率、道具概率和抽取池。
- `node-recognition.json`、`floor-recognition.json`、`artifact-recognition.json` 与 `recognition-profiles.json` 是识别词典、模板和阈值来源。

修改资源清单后运行 `node --test tests/test_package_resources.mjs`。该测试检查引用文件存在且进入 Electron 资源表。
