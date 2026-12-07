# 内置素材约定

`config/assets.json` 的 path 字段是运行时的内置素材清单。应用启动时按逻辑键解析清单路径。

- `enemies/`、`operators/`：动画、脚点锚点、角色头像和生成素材。
- `nodes/`、`backgrounds/`、`markers/`：地图节点、地图背景和标记。
- `effects/`、`player-tools/`：地图效果与玩家道具。
- `recognition/`：模板、玩家标记和识别模型数据。
- `audio/`、`ui/`、`credits/`：背景音效、页面图片与鸣谢图。

添加运行资源时，更新 `config/assets.json`。从 HTML 或 CSS 静态引用的图片也会被发布扫描器纳入。按变量名动态拼出的道具资源由打包配置对 `assets/player-tools/` 显式收集。

未被运行清单引用的源录制、实验导出和历史描边不会进入发行包。保留源素材便于重新编码和生成动画，不要因它未打包就删除源文件。用户导入动画存于独立用户数据，不应复制进项目默认素材。
