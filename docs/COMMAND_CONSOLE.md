# 地图命令控制台

维护入口：commands/map-command-system.mjs 定义语法和分派，app.js 实现会话命令回调及 DOM 控制台，见 commands/README.md 和 tests/test_sample_regressions.mjs。

按反引号键 `` ` `` 全局打开或关闭控制台，即使焦点位于其它输入框也有效。输入 `help` 查看指令总表，输入 `help hunter` 等命令查看单项说明和示例。方向键上/下可浏览最近 100 条历史指令，`Esc` 或右上角关闭按钮退出。控制台只保留最近 300 条输出，避免长时间调试时持续增加页面内存。

同一个命令分发器同时服务于控制台、地图节点点击、构型/楼层选择、追猎者按钮、调试节点、实托邦、自动识别同步和公开调试接口。页面操作不再维护一套独立实现。

## 快捷键与识别调试

菜单中的「快捷键设置」和控制台共用同一份按键配置。输入框内保留文字编辑键。清除一个操作后，仍可用菜单完成该操作。

输入 `gamemode 1` 后，「地图与工具」会显示节点调试和「调试工具与事件记录」，识别工作台也会显示诊断开关。事件记录可回看开启前最近 8 条会话事件。输入 `gamemode 0` 返回常规界面，并取消尚未完成的调试选点。已应用的地图改动可在调试模式中恢复。

| 示例 | 效果 |
| --- | --- |
| `bind list` | 查看操作 ID、当前绑定及是否已清除 |
| `bind set guide F2` | 将「使用指引」改为 F2 |
| `bind clear guide` | 清除「使用指引」的按键 |
| `bind reset` | 恢复默认组合 |
| `gamemode 1` | 开放识别诊断，在识别工作台勾选调试后查看细节 |
| `gamemode 0` | 收起诊断并回到普通工作台 |

默认操作有 guide（F1）、workbench（Alt+R）、hunters（Alt+H）、fit（Alt+M）、fullscreen（Alt+Enter）、undo（Ctrl+Z）、redo（Ctrl+Shift+Z）、settings（Alt+K）。冲突组合会显示占用者。桌面版保存到当前用户档案，网页版保存在当前站点。

## 坐标格式

固定节点可以写成以下任一格式：

- `r2c3`
- `r2-c3`
- `f3-r2-c3`

解析后必须命中当前构型中的有效节点，否则命令会被拒绝。

## 指令

| 指令 | 作用 |
| --- | --- |
| `help [指令]` | 查看总帮助或某项命令说明 |
| `status` | 查看构型、玩家、追猎者、行动力和对象数量 |
| `map list [楼层]` | 列出全部或指定楼层构型 |
| `map set <构型>` | 切换构型并初始化该地图会话 |
| `map restore` | 恢复当前构型的原始节点与道路，清除本构型调试修改 |
| `floor <1-6>` | 切换楼层并载入该层第一个构型 |
| `player move <节点>` | 使用正式移动链路移动玩家，播放动画、扣 AP、写入撤销栈并触发追猎者 |
| `hunter list` | 列出追猎者 ID、名称和规则摘要 |
| `hunter select <ID>` | 选择追猎者并重新初始化其单位与状态机 |
| `hunter move <节点> [单位]` | 将主追猎者或指定召唤单位动画移动到目标节点，不推进规则回合 |
| `hunter advance` | 强制结算一次追猎者回合 |
| `hunter spawn` | 按追猎者规则重新生成 |
| `node show <节点>` | 查看节点当前语义、坐标和标识 |
| `node set <节点> <类型>` | 修改固定节点语义与显示素材 |
| `node types` | 列出可用节点类型 |
| `marker set <节点> <类型>` | 放置调试语义节点 |
| `marker clear <节点\|all>` | 清除一个或全部调试语义节点 |
| `marker link <节点1> <节点2>` | 建立一对曲折密道 |
| `marker random` | 重新生成随机调试节点 |
| `flag set <节点> <标识>` | 设置节点右上角的紫色标识 |
| `flag clear <节点\|all>` | 清除一个或全部紫色标识 |
| `flag types` | 列出标识 ID 与名称 |
| `edge add/remove <节点1> <节点2>` | 调试添加或删除道路 |
| `ap set/add <数值>` | 设置行动力或增加指定数值 |
| `area set <节点> [难度]` | 设置实托邦中心和可选难度；N0-N11 使用曼哈顿半径 2，N12 及以上使用曼哈顿半径 3 |
| `area level <难度>` | 修改当前实托邦难度 |
| `area clear` | 清除实托邦 |
| `operator list/set/interact` | 管理干员或触发互动动画 |
| `item list/give/use/clear` | 管理玩家调试道具 |
| `view path/hover-path <on\|off>` | 切换路径图层 |
| `undo` | 撤销上一次玩家移动及对应追猎回合 |
| `reset` | 重置当前地图会话 |
| `recognition apply` | 同步当前识别候选到地图 |
| `fullscreen` | 切换地图全屏 |
| `clear` | 清空命令输出 |

带空格的参数可以使用单引号或双引号。中文节点名和常用中文指令别名可直接使用，例如：

```text
地图 set 3j
节点 set r2c3 秘境行商
标识 set r2c3 谜题与谜底
玩家 move r2c3
```

## 调试接口

控制台在页面暴露只读对象 `window.LCBCommand`：

```js
await window.LCBCommand.execute("map set 3j");
await window.LCBCommand.execute("node set r2c3 secret_shop");
window.LCBCommand.commands();
```

每次执行结束都会派发 `lcb:command-executed` 事件，事件 `detail` 包含原始命令、规范命令名、成功状态和提示文本，便于后续自动化、插件或调试面板接入。
