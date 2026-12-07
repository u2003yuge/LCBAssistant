# 敌人战斗特效复刻

## 当前原型：C-2「寒灾」

网页中的寒灾敌人现在支持一层实时特效叠加。特效层跟随敌人的 WebM 锚点，不修改原始敌人视频：

- `attack` / `skill_1`：冰裂贴图 + 小型寒霜粒子
- `skill_2`：同一组素材以更高亮度和更强脉冲显示
- `move`：寒灾移动时显示寒霜拖尾
- `idle`、`die`、`reborn`：特效层保留但透明

寒灾走过的节点仍然在规则层记录为不可通过，但视觉上改为黑冰冻结节点，不再显示红色叉号或“禁行”文字。冻结层是自制的正视卡通 2D 图集：节点圆面保持透明，底部有分层底座和尖锐黑冰/源石晶体，侧面以深灰分面和窄白高光表现厚度，顶部附着白色霜沿；生成阶段由小三角雪粒和晶体逐步长出，Idle 阶段保留少量缓慢上升、消散的白色粒子。

节点图集接入：

- `assets/effects/node-freeze/generation-atlas.png`：37 帧，1.8 秒生成动画
- `assets/effects/node-freeze/idle-atlas.png`：72 帧，3.8 秒循环 Idle
- `assets/effects/node-freeze/overlay.png`：加载失败或静态预览的透明 fallback
- `assets/effects/node-freeze/animation.json`：256 像素帧、图集网格与时长元数据

Unity 原始导出同时保存在 `D:\unity\LCB_Assitant\Exports\node-freeze-2d-preview`，完整展示图为 `showcase.png`。网页预览可打开：`http://127.0.0.1:4173/?preview=freeze`；也可在命令控制台执行 `freeze preview`，用 `freeze replay` 重播生成动画。

### 2026-10-07 节点冻结更新

底座上移，黑冰前沿遮住节点下缘；上半圈保留不等大的黑冰晶体，并以少量短小碎晶填补间隙。粒子改为 18 个错相位的冰屑，具有不同形状、明度和横向漂移，以上升为主、少量缓慢飘落，出生和消散时平滑淡入淡出。

网页只显示 Unity 图集，不再叠加旧的 SVG 霜片和圆周装饰。圆面只有低透明度霜膜，原节点图标和点击区域保留。冻结图集使用独立资源版本号，叠加层位于全部节点之后，继续沿用节点中心的缩放锚点。

图集在网页中的外层缩放按可见像素校准：Unity 的 256px 帧包含透明边距，实际霜膜直径约占 51%，因此网页使用约 0.54 的图标比例系数，使霜膜外缘与节点图标外缘重合，同时避免底座和上方冰晶被一起放大。

Unity 导出器将预乘颜色转换为 PNG 的直通透明色，以免网页霜膜和粒子变黑。重新导出后同步 `generation-atlas.png`、`idle-atlas.png`、`overlay.png`、`animation.json` 到网页的 `assets/effects/node-freeze/`，同时更新 `effects.enemyC2.nodeFreeze` 下三项资源的 `revision`。

接入文件：

- `config/assets.json`：`effects.enemyC2`
- `assets/effects/enemies/c2-icebreak.png`
- `assets/effects/enemies/c2-frost.png`
- `app.js`：`hunterEffectMarkup`、`syncHunterEffectLayers`
- `styles.css`：`hunter-effect-*` 样式和动画

## 资源来源

原始解包资源来自：

```text
E:\mrfz\assets\battle\prefabs\effects\Texture2D\icebrk_01.png
E:\mrfz\assets\battle\prefabs\effects\Texture2D\rfrost_01.png
```

文件在复制到项目后保持 SHA-256 不变。`config/assets.json` 中的 `sourceAsset` 字段保留了原始路径，便于审计和替换。

## 为什么先做实时层

敌人 WebM 已经包含角色动作和部分原始画面，而 Unity 特效 Prefab 解包后通常只剩数字化的 `MonoBehaviour`、Mesh 和纹理，原始 Prefab 名称并不完整保留。实时层可以先复用已确认的纹理和动画事件，再逐步补上 UV 滚动、溶解、粒子发射和方向参数；效果不满意时只替换素材或时间轴，不必重新编码整段 WebM。

## 接入下一个敌人

1. 从目标敌人的 `assets/enemies/<id>` 和 `素材/enemies/<名称>` 确认动作名与持续时间。
2. 从 `E:\mrfz\assets\battle\prefabs\effects\Texture2D` 选择可验证的透明纹理，并复制到 `assets/effects/enemies/`。
3. 在 `config/assets.json` 增加 `effects.enemy<Id>`，写入 `sourceAsset`。
4. 在 `hunterEffectMarkup` 中把动作名映射到效果组；只在 `syncHunterEffectLayers` 中切换状态，不在每帧重建 SVG。
5. 用网页切换目标敌人，检查效果层是否跟随敌人移动、朝向和动画交叉淡入。

## 当前限制

这版是“可运行的视觉原型”，不是从 Unity Prefab 完整还原的渲染器。它还没有解析特效 Prefab 的全部发射器参数、UV 滚动曲线、溶解阈值和 Mesh 深度关系。下一步应为具体敌人建立 `effectKey -> MonoBehaviour -> Texture2D/Mesh` 映射，再把固定贴图替换成时间轴或序列帧。

原始游戏资源仅用于本地研究和原型验证，公开发布或分发时需要单独确认版权和再分发范围。
