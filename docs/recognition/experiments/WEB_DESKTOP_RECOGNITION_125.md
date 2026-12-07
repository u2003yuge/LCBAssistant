# 网页与桌面识别接入（任务125）

## 结果

网页和 Electron 桌面版现在共用同一个前端识别流水线、请求结构和返回结构。两端的区别只在
本机能力桥接层：桌面使用安全的 Electron IPC，网页使用同源 HTTP API 和浏览器屏幕共享。
构造、节点 OCR、图标复核、玩家定位、行动力、跨帧补全和自动同步逻辑不再各自维护一套。

## 运行架构

```text
网页截图导入 / 浏览器 getDisplayMedia / Electron desktopCapturer
                          |
                    1280x720 规范帧
                          |
          nativeRecognitionRequest（统一请求）
                  /                       \
       网页同源 HTTP API              Electron IPC
                  \                       /
           常驻 PaddleOCR / OpenCV 识别侧车
                          |
              processRecognitionImage（统一结果）
                          |
      Canny构造 + 节点语义 + 玩家/AP + 视频时序融合
                          |
                   网页/桌面共同界面
```

## 网页版

使用：

```powershell
npm run preview
```

然后打开 `http://127.0.0.1:4173/`。本地服务提供：

- `GET /api/recognition/status`：检查 OCR、OpenCV 和本地侧车；
- `POST /api/recognition/ocr`：完整 Canny 固定网格、MAA PaddleOCR、图标和玩家识别；
- `POST /api/recognition/templates`：受控素材目录内的模板复核。

`JsonLineSidecar` 保持 Python/ONNX 进程常驻并串行化同一模型请求，避免每次截图重新加载模型。
请求体限制为 12 MiB；模板文件只能解析到项目发布的节点、玩家和 MAA 素材目录，任意本地路径
不会传给识别器。

“自动监控托管”在浏览器中显示“选择屏幕或程序窗口（浏览器授权）”。点击开始后才调用
`getDisplayMedia`，由浏览器显示系统选择器；应用不能静默枚举或截取其它窗口。画面停止共享、
退出监控或切换模式时会释放视频轨道。音频始终关闭，程序只读取像素，不向目标窗口发输入。

浏览器屏幕捕获要求安全上下文；`127.0.0.1`/`localhost` 满足要求。直接双击 `index.html`、
使用不带本地 API 的静态服务器或远程纯静态托管时，MAA OCR 不可用，只能使用浏览器内
Canvas/OpenCV.js 回退，且不能保证与本地完整版相同的准确率和性能。

## 桌面版

Electron 保持原有安全边界：渲染进程只获得 `LCBDesktop` 中只读方法，不具备向其它程序发送
键鼠输入的接口。`desktopCapturer` 选择窗口后，主进程可在一次 IPC 中完成 1280x720 截图和
原生 OCR，减少重复 PNG 编解码；不满足直接路径条件时仍回到统一 renderer 流水线。

新增的 `recognition/web-recognition-api.mjs` 不会覆盖桌面桥接，`recognitionApi()` 始终优先
使用 `window.LCBDesktop`。因此打包软件仍使用 `extraResources/cv` 中的 OCR 模型、识别程序和
外置素材；网页适配不会把打包版改成 HTTP 依赖。

## 共用的视频行为

两端都使用 `VideoObservationTracker`：

- 大型画面变化先待确认，第二个稳定新场景才清空旧地图；
- 节点按固定网格槽位逐帧补全，单帧 `unknown` 不擦除已知值；
- 玩家新位置默认两帧确认，产生 `player-moved` 后才成为正式移动；
- 自动托管只在节点、行动力或已确认玩家位置变化时同步上方地图；
- 慢识别帧不会并发叠加，下一次计时触发会直接跳过。

## 已验证链路

- 网页运行时状态返回 `local-web-sidecar`，MAA OCR 与模板侧车均可用；
- `示例/1c.png` 通过 HTTP 完整识别得到构造 `1c` 和 13 个固定节点结果；
- 独立模板 HTTP 请求由 `opencv-hybrid` 返回匹配结果；
- Electron 开发版成功启动并加载统一页面；
- 网页适配器覆盖状态、OCR、模板、共享流复用、轨道释放和截图直识别测试。

首次网页 OCR 的端到端实测约 1367 ms，其中识别器报告约 535 ms；首次请求包含 ONNX 进程和
模型初始化。该数字不是稳定帧性能，后续请求会复用常驻进程及视频静态缓存。

## 文件职责

- `recognition/web-recognition-api.mjs`：网页 HTTP 与屏幕共享桥接。
- `tools/preview_server.py`：静态页面、受控识别 API 和常驻侧车管理。
- `desktop/preload.cjs`、`desktop/main.cjs`：桌面 IPC 和窗口截图桥接。
- `app.js`：选择桥接并运行统一识别/融合/同步流程。
- `tests/test_web_recognition_api.mjs`、`tests/test_preview_server.py`：网页与服务安全边界回归。
