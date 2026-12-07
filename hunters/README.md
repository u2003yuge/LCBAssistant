# 追猎者模块入口

- 注册与定义：`index.mjs`。
- 基类与公共路径执行：`HunterBase.mjs`、`AdvancedHunters.mjs`。
- 独立规则：`ProtoHunter.mjs`、`ChargerHunter.mjs`、`JetHunter.mjs`、`KnightHunter.mjs`、`DiceHunter.mjs`、`RosterHunter.mjs`。
- 移动规则共用逻辑：`artifact-movement.mjs`、`artifact-random.mjs`、`floor-selection.mjs`、`grid-ranges.mjs`、`thread-control.mjs`。
- 渲染辅助：`ground-anchor.mjs`、`animation-assets.mjs`、`center-symmetry.mjs`、`lorentz-laser.mjs`、`bolivar-range.mjs`、`kingdom-movement.mjs`。
- 回合上下文和命令执行位于根目录 `app.js`。追猎者规则只产出命令，不直接修改 DOM。

对应接口见[追猎者模块指南](../docs/HUNTER_MODULES.md)。按角色定位测试见[维护者索引](../docs/README.md)。

