# 系统架构与开发入口

## 启动链

浏览器和 Electron 共用一个 Renderer 应用。Electron 主进程只管理窗口、文件/配置持久化、只读截图和本地 CV/OCR sidecar。预加载脚本通过有限的 IPC 函数向 Renderer 提供这些能力。

```text
index.html + styles.css
        |
      app.js  —— 会话状态、交互编排和 SVG 图层
       / | \
  hunters effects recognition
      |        |
    config   desktop/preload.cjs —— desktop/main.cjs
```

### 主入口

- `index.html` 是静态页面入口，加载配置文件和 `app.js`。
- `app.js` 持有玩家会话状态，协调输入、回合、动画、保存、识别和地图重绘。
- `hunters/index.mjs` 注册所有追猎者类。规则从回合上下文返回命令，再由 `app.js` 统一执行。
- `recognition/` 是可独立测试的图像、构造、节点、文字和证据融合逻辑。
- `effects/` 放独立的效果状态机、动画图层和资源播放控制。
- `config/assets.json` 是 Renderer 媒体资源索引。资源以逻辑键引用，打包时不扫描图片目录猜测用途。
- `desktop/main.cjs` 与 `desktop/preload.cjs` 构成桌面边界。Renderer 只能请求明确列出的只读捕获或配置操作。

## 状态与绘制

一次玩家移动的正常入口是地图交互处理器。玩家、道具、地图层和追猎者状态在 `app.js` 更新，规则类只计算计划和攻击条件。绘制由完整 SVG 地图构建和静态地图未变时的轻量更新两条路径完成。新增视觉层需要检查两条路径，以及动画过程中 SVG 重建时的效果生命周期。

存档数据包含当前楼层和各楼层会话。持久化由 `ui/save-slots.mjs` 管理，运动中的临时采样帧不进入存档。更新状态字段时检查撤销快照、楼层快照、存档兼容和测试夹具。

## 模块复用边界

- 纯规则或几何计算优先放入不依赖 DOM 的 `.mjs` 模块。
- 多处调用具有同一输入与语义时才抽共享函数。仅有外观相似但时序、所有权或失败处理不同的流程保留独立入口。
- `app.js` 负责组装状态与 DOM，不把每个追猎者、识别器或效果的完整规则继续堆进主文件。
- 动画创建必须明确清理资源的触发点，包括正常结束、切换场景、重置和异步回调过期。

## 打包与素材

`electron-builder.config.cjs` 从 `config/assets.json` 收集所有配置资源，并扫描 `app.js`、`index.html`、`styles.css` 中静态声明的资源路径。道具资源按运行时逻辑键动态选择，所以只将 `assets/player-tools/` 的一层文件加入发行清单。清单以显式路径取代整个 `assets/**/*` 目录，因此来源视频、历史描边版本、评测模型和未引用素材不会自动进入 ASAR。

新增动态资源时，在打包配置的精确白名单中加入路径，并在 `tests/test_package_resources.mjs` 中验证存在且被打包。不要通过整目录 glob 来修复单个缺失素材。

识别 CV 模型按 sidecar 资源单独复制到 `resources/cv`。不要同时将同一大模型放进 ASAR，否则桌面包会产生两份副本。素材清理只针对能够由引用扫描确认未使用、且不属于源素材/用户导入的文件。源动画保留在工作树，以便重新描边和替换。

## 开发与验证

- 单元测试：`npm test`。
- 本地网页预览：`npm run preview`，默认监听 `127.0.0.1:4173`。
- 窗口同步端到端烟测：启动预览服务后运行 `node tools/smoke-window-snapshot.mjs`。
- Win32 目录打包：`electron-builder --config electron-builder.config.cjs --win --x64 --dir`。正式管理员包需要 EXE 内嵌 `requireAdministrator` manifest。

测试输出、截屏、暂存包和体积评测放在 `outputs/` 或 `release/`，不要把它们误认为运行时源码。
