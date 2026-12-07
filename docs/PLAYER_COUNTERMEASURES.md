# 玩家反制道具

入口映射见 effects/README.md 与 docs/README.md。玩家道具状态归 player-countermeasures.mjs，视觉效果归 effects/counter-*.mjs，app.js 负责玩家/地图坐标与行动时序。以现行实现和 tests/test_player_countermeasures.mjs 为准。

核心状态和边界见 `player-countermeasures.mjs`；屏幕动效见 `effects/counter-*.mjs`，地图交互由 `app.js` 协调。本页的规则用于查找入口，回归测试见 `tests/test_player_countermeasures.mjs`。

地图右上角的三格道具栏显示道具图标和名称，截取地图画面时会一起显示。点击道具格，使用或丢弃按钮会出现在栏位下方。

右侧「抽取道具」往第一个空格加入道具，可以持有多个同名道具。满格时先丢弃或使用一件。右侧「动画」开关控制中央抽取动画，设置在刷新后保留。抽取、部署、投掷和丢弃均不消耗行动力。手中道具随当前会话跨楼层保留。

输入 `gamemode 1` 后，右侧可「指定道具」。每次抽取都会获得所选道具，动画也会停在该图标上。选择「按概率抽取」或输入 `gamemode 0` 可恢复随机抽取。

闪光弹在释放时从玩家所在节点向外散开，约 30 毫秒达到致盲亮度，约 2.4 秒后消失。五种配色按洗牌袋依次抽取，每轮五次各出现一次，轮次交界也避免连续同色。右侧「闪光特效」只控制画面，关闭后闪光弹仍按规则结算眩晕。开关设置会在刷新后保留。

| 道具 | 概率 | 使用与结算 |
| --- | ---: | --- |
| 地雷 | 60% | 点「部署地雷」，选当前地图未被占用的节点。追猎者经过该格会触发地雷，结束当次移动并停在该格，随后失去两次行动。玩家只有在移动后的最终落点恰好是地雷节点时才会触发地雷并跳过下一回合。经过该格但落在其它节点时不会触发。 |
| 闪光弹 | 30% | 点「投掷闪光弹」，命中与玩家处在同一张地图且位于城防炮范围内的追猎者。范围覆盖中心及周围 20 格，排除 5×5 外框的四个角。每个命中单位跳过接下来的两次行动。 |
| 不死图腾 | 10% | 持有即可生效，自动消耗一个抵消当次追猎，并保护随后的两个玩家行动回合。守护期间免疫后续追猎，留在栏内的其它图腾不消耗。 |

地雷部署后留在对应楼层和构造，包括主地图、余径与树洞。追猎者的道路移动检查经过的节点，直接位移检查落点，曲折密道入口和出口按经过顺序结算。玩家移动只检查最终落点。玩家眩晕与图腾守护随玩家跨层，追猎者眩晕按对应单位的行动计数。

地雷触发时先播放 Attack。Attack 播完后在触发节点显示短暂的火焰和火星，同时播放 Die。

不死图腾消耗时在玩家头顶播放约 1.8 秒的动画。玩家脚下的金色光圈和轮廓光会持续到无敌结束。

## 代码入口

- `player-countermeasures.mjs` 管理权重、三格存储、地雷消耗、眩晕截止回合和图腾保护期限。
- `app.js` 的 `detonateCounterMine` 处理地雷消耗和眩晕。主图、余径、树洞的玩家移动入口先查路径，再提交落点。追猎者的逐步移动接入 `applyHunterCommand`，手动移动、余径猎犬和自由追逐各在自己的移动入口检查地雷。
- `triggerPursuit` 统一写入追猎结果。余径猎犬写入独立的地图运行状态，也在写入前检查图腾。
- `movementSnapshot` 记录道具状态。一次访问内的撤销和重做恢复移动与道具状态。重新进入楼层时保留共享道具状态，旧楼层的移动历史按原有地图逻辑恢复。
- `assets/player-tools/` 存放道具图标和地雷的触发、消失动画。Electron 的素材白名单在 `electron-builder.config.cjs`。
- `effects/counter-mine.mjs` 用独立的地图特效图层串联两段动画和爆炸素材，使地图重绘时仍能连续播放。

## 验证

执行 `npm test`。其中 `tests/test_player_countermeasures.mjs` 覆盖概率边界、满格、按路径触发、独立眩晕和图腾计时。在预览菜单打开「核心玩法」可以查看玩家版操作说明。

## 爆炸素材

`assets/player-tools/mine-burst.webp` 由内置 ImageGen 生成，转换为保留透明通道的 WebP。

> Stylized concept game VFX sprite. Generate one original, compact explosion for a dark strategy board game, genuinely transparent RGBA background. One centered low, broad burst of amber-orange flame with a pale-gold core, a few short outward sparks and a thin soft charcoal-smoke fringe. Hand-painted 2D game artwork in three-quarter view, crisp readable silhouette at 70 pixels. Place the ground contact point at 50% width and 75% height, with generous transparent padding all around and nothing touching the frame. One isolated effect in one square image. No characters, mine, ground plane, scenery, text, logo, or watermark.
