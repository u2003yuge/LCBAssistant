# 地图和角色特效入口

- 玩家反制动效：`counter-mine.mjs`、`counter-placement.mjs`、`counter-totem.mjs`、`counter-yu.mjs`。
- 地图状态效果：`node-freeze.mjs`、`flowerbed.mjs`、`terminal-wave.mjs`、`black-snake-fireball.mjs`、`mechanist-star.mjs`。
- 追猎者特殊攻击：`bolivar-seal.mjs`、`theresis-slash.mjs`、`weather-eye.mjs`、`woodsplit-afterimages.mjs`。
- SVG 主图层顺序及状态投影由根目录 `app.js` 负责。跨组件动画状态机放在此目录。
- 图片、视频与音频路径必须列入 `config/assets.json`，或列入打包配置支持的动态道具目录。

坐标锚点、图层层级与生命周期约定见[地图特效协议](../docs/MAP_EFFECT_SYSTEM.md)。

