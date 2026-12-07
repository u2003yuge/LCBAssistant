# Electron 主进程入口

- `main.cjs` 管理 BrowserWindow、本地 HTTP 服务、窗口截图 IPC 和 CV/OCR sidecar。
- `preload.cjs` 是 Renderer 的 API 白名单。新增 IPC 时需同时实现主进程处理器和预加载方法。
- `user-assets.cjs` 管理用户动画素材。用户导入内容存于应用用户数据目录，不属于内置素材包。
- `hunter-config.cjs` 提供追猎者文案的读取、校验和保存。

窗口同步按用户操作抓取单帧，不模拟游戏输入。打包将 `desktop/bin` 原生程序放入 `resources/cv`，避免在 ASAR 中重复放入。系统边界见[架构文档](../docs/ARCHITECTURE.md)。

