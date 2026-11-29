<div align="center">
  <img src="assets/ui/lcb-icon.png" width="120" alt="LCB">
  <h1>LCBAssistant</h1>
  <p><strong>老缠杯 #4 · 黑流树海追猎模拟小程序 Demo</strong></p>
  <p>在一张地图上记录走图、追猎回合和反制道具。</p>
</div>

## 下载 Windows Demo

| 平台 | 下载 Windows x64 ZIP |
| --- | --- |
| GitHub | [下载 Demo.zip](https://github.com/u2003yuge/LCBAssistant/releases/download/v0.11.9-demo.4/Demo.zip) |
| GitCode | [https://gitcode.com/u2003yuge/LCBAssistant/releases/download/latest/Demo.zip](https://gitcode.com/u2003yuge/LCBAssistant/releases/download/latest/Demo.zip) |

完整解压后，双击文件夹里的 `LCB Assistant Demo.exe`，并在 Windows 弹出的用户账户控制窗口中选择「是」。程序需要管理员权限才能识别以管理员权限运行的游戏窗口。发行页的 `Source code` 压缩包用于查看项目代码。

## 第一次使用

1. 打开「使用指引」，点击「点击进行新手指引」。箭头和方框会指出实际可以操作的按钮和地图节点。
2. 在《明日方舟》中选择集成战略「沉沦者的黑流树海」，难度 N10 或以上。第一层是安全区。
3. 进入追猎楼层后，点击「抽取本层追猎者」，部署棋子，再点「正式开始」。第六层按规则布置三只猎犬 proto。
4. 点击地图走图。大多数追猎者会在你移动后向你靠近，同格时触发追猎。游戏战斗掉血后，可以在右侧抽取反制道具。

## 地图与识别

| 操作 | 用途 |
| --- | --- |
| 截图识别 | 导入游戏地图截图。构造确认后，自动显示对应地图并覆盖已识别的节点。可在工作台关闭自动同步。 |
| 连接窗口 | 选择游戏窗口，停在地图上后点击「立即同步」。桌面版也可使用 `Ctrl+Shift+F8`。 |
| 右键地图节点 | 修改节点类型。下一次同步可用新的识别结果覆盖该节点。 |
| 角色菜单 | 切换玩家贴图，或导入透明 WebM 动作并添加白边。 |
| 地图右上道具栏 | 查看和使用地雷、闪光弹、不死图腾，最多同时持有三件。 |

识别结果会显示游戏截图中的玩家位置，模拟地图上的棋子由玩家操作。

## Demo 追猎者

| | | | |
| --- | --- | --- | --- |
| 喷气人 | 克雷松 | 邪魔的利刃 | 三侠客 |
| 变形者集群 | 猎犬 proto | 无阻冲锋官 | 最后的骑士 |
| 震风虫 | 熔火蜗 | 复仇者 | 木裂 |
| 皇帝的利刃 | 假想敌 | 阿米娅 | 特雷西斯 |

## 从源码运行

在 Windows 上准备 Node.js 22.12 或更新版本及 Python 3，然后执行：

```powershell
npm ci
npm run build:cv
npm start
```

运行 `npm run preview` 后可在 [http://127.0.0.1:4173/](http://127.0.0.1:4173/) 打开网页预览。运行 `npm run dist` 可打包 Windows 版。

## 反馈与交流

遇到问题可以填写[飞书问卷](https://vcnbjpw1okol.feishu.cn/share/base/form/shrcnBER1RW0kFZ5g1DrF9Sdv0c)，也可以加入 QQ 群 **1137393461**。

免费的star点一点。B站关注u2003渔歌谢谢喵，后续可能会出一期开发小故事（但是可能偏技术向而且很长很碎）。
