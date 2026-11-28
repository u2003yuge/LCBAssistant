# 游戏素材预留目录

此目录只预留运行时素材位置，当前不包含任何未经确认许可的游戏图片。素材是否启用由 `../config/assets.json` 控制；将文件放入下列分类目录后，把对应条目的 `path` 改为相对于 `assets/` 的路径即可。

```text
assets/
  backgrounds/  # 地图背景、出生场景底图
    background/ # 按英文文件名保存的 bg_1.png - bg_6.png
  nodes/        # 固定地图节点和出生点图标
    node_color/ # 按英文文件名保存的 icon_*.png 节点素材
  markers/      # 调试节点、曲折密道和事件标记
  actors/       # 玩家、追猎者及悬停预览图标
  enemies/      # 按追猎者 ID 分组的头像与 WebM 动画
  operators/    # 可替换的干员头像与 WebM 动画
  recognition/  # 只用于识别的玩家指针、HUD 与模板
  effects/      # 封印等地图效果
```

## 素材接口约定

- 优先使用 PNG/WebP 透明图标；背景可使用 JPG/PNG/WebP。
- `config/assets.json` 的 `basePath` 默认是 `assets`，每个 `path` 使用正斜杠相对路径，例如 `nodes/battle.png`。
- 当前已接入 `../素材/背景/` 的 `bg_1.png` - `bg_6.png`，程序按 I-VI 层自动选择 `backgrounds/background/bg_<floor>.png`。
- 当前已接入 `../素材/节点_color/` 的英文命名节点素材，清单中的 `battleNormal`、`door`、`shop` 等键对应 `icon_*` 文件；调试标记也复用这些节点图标。
- `evacuate`、`savageBuoy`、`stepEmptyFocus` 等特殊/状态图标也保留为独立键，后续识别或预览功能可以直接通过 `window.LCBAssets.url("nodes", key)` 使用。
- 建议按清单中的 `recommendedSize` 提供 2 倍分辨率，界面会根据 SVG 槽位缩放。当前地图显示槽位约为：普通/出生点 120、终点 140、调试标记 76、悬停预览 84（SVG 逻辑单位）；林间空地使用 `icon_empty$0.png`，但不绘制额外的圆形底板或路线圆环。若替换为游戏内素材，应尽量保留透明边距和主体比例。
- 清单中的 `path: null` 会自动回退到内置 SVG/CSS 占位，不影响地图和规则调试。
- `enemies/<id>/` 与 `config/assets.json.enemies` 共同定义追猎者动画。猎犬使用 `idle/move/attack/die`；无阻冲锋官另有 `die_loop/die_end` 与带 `_2` 的二阶段动作；喷气人使用 `move_01/move_02/takeoff/land`。所有路径均为项目相对路径，发行包保留目录结构。
- `recognition/player/` 中的 `cursor_tip.png`、`cursor_body_soft_shadow.png`、`head.png` 和 `heart_star.png` 只供识别器使用，不会替代地图节点或干员显示。
- 仅替换素材文件或清单路径即可，不需要修改地图、追猎者或识别逻辑。

素材来源、授权和再分发范围请在纳入正式版本前单独记录到 `../docs/REFERENCE_REPOS.md` 或发行说明中。
