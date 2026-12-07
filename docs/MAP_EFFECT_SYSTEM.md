# 统一场地特效协议

当前模块地图见 effects/README.md。特效逻辑由 effects/ 内模块持有，app.js 负责插入地图对应图层；测试位于 tests/。本文件描述图层协议，不保证下方每个旧效果已迁移到该通用 schema。

入口文件为 `effects/` 中的特效模块和 `app.js` 的图层组装。当前分层、状态所有权与验证入口见[系统架构](ARCHITECTURE.md)及[维护者索引](README.md)。

地图规则和视觉特效分离：规则仍写入 `state.mapEffects`，渲染统一由 `mapEffectMarkup()` 生成到 SVG 的 `.map-effect-layer`。效果不放进追猎者 token，因此追猎者移动时不会带走地面特效。

## 效果数据

最小格式：

```js
{
  effect: "flame-mark",
  anchor: "node",
  nodeId: "f3-r3-c5",
  phase: "sustain",
  persistent: true,
  label: "灼烧",
  layers: [
    { asset: "floorEffects.flame", blend: "normal", width: 116, height: 116 }
  ]
}
```

可用锚点：

| anchor | 数据 | 适用场景 |
| --- | --- | --- |
| `node` | `nodeId` | 单个圆形节点状态 |
| `node-set` | `nodeIds` | 多节点连续污染、王国、范围封锁 |
| `cell` | `row` + `column` 或 `cellId` | 四节点之间的地面方格 |
| `edge` | `from` + `to` | 道路封锁、锁定线、裂痕 |
| `world` | `x,y,width,height` | 地图固定区域或特殊场地 |
| `actor` | 由追猎者/角色层自行处理 | 只跟随角色的局部特效 |

生命周期用 `phase` 表达：`spawn`、`expand`、`sustain`、`pulse`、`fade`。规则效果是否保留由 `persistent`、`expiresTurn` 和现有 `mapEffectIdentity()` 决定；`phase` 只影响视觉，不改变规则。

## 分层约定

统一层按以下顺序绘制：

1. `underlay`：地面染色、阴影、范围底色。
2. `surface`：冰面、火焰、污染、封锁主体。
3. `edge`：裂纹、描边、锁定线和高光。
4. `particles`：碎片、火星、雪尘，适合以后挂接 sprite 序列或粒子 canvas。
5. `overlay`：必须压在节点图标上的局部标志。
6. `label`：只有规则需要明确提示时才显示文字。

颜色和混合模式按材质选择：黑色主体使用 `normal` 或 `multiply`，颜色染色使用 `normal`/`overlay`，白色闪光和发光粒子才使用 `screen`/`add`。不能把整组效果统一设成 `screen`。

`layers` 是可选的素材层列表。每层通过 `effects` 资源表中的键引用 PNG/WebP，并可单独设置 `x/y/width/height/blend`；因此同一个几何锚点可以组合暗色主体、裂纹、边缘高光和粒子，而不需要修改地图绘制函数。

节点效果可以附带 `radius`。渲染器会按当前地图网格间距换算范围，适合炮击锁定、爆炸预警等效果；没有 `radius` 的节点效果仍只覆盖单个节点。

## 迁移顺序

1. 先将 `floor-lock`、`flame-mark`、`bolivar-lock` 接入 `node` / `node-set`。
2. 将 `weather-eye` 的四节点区域改成 `cell` 效果集合，保留现有 0-15 邻接遮罩素材。
3. 将炮击锁定改成 `cell` 或 `node-set`，把警告范围和命中事件分开。
4. 冻结效果使用 `node` 的正视黑冰附着图集，节点圆面保持透明以露出原始节点；区域冻结使用 `cell`，不要把方形地面贴图直接压在圆形节点上。
5. 最后再把 `particles` 和视频/Spine 动画接入相同生命周期。

## 当前冻结节点实现

寒灾（C-2）的冻结节点由 `effects/node-freeze.mjs` 统一驱动。每个节点记录出生时间，只在首次出现时播放 1.8 秒生成动画，之后循环 3.8 秒 Idle；地图重绘不会重新播放已有节点。两个共享图集按约 20 FPS 更新，`prefers-reduced-motion` 开启时固定到 Idle 首帧。视觉层通过 `data-frozen-node` 挂在现有节点组内部，因此点击命中区域仍由 `.node-hit` 提供，冻结效果不会截获交互。

新增效果只需增加：效果数据、素材层定义和 CSS/粒子样式；不应在 `drawMap()` 内新增针对某个效果的分支。
