# 识别模块

网页与 Electron 现在共用同一个识别契约。Electron 通过 `desktop/preload.cjs` 暴露接口，
本地网页通过 `web-recognition-api.mjs` 调用 `tools/preview_server.py` 的同源接口；两条路径
最终进入相同的固定网格、OCR、玩家和视频时序融合流程。运行与安全边界见
`docs/recognition/experiments/WEB_DESKTOP_RECOGNITION_125.md`。

本目录是黑流树海截图识别的浏览器端第一阶段。它只接收图像像素并返回可解释的候选结果，不发送任何游戏输入。

- `frame-normalizer.mjs`：将原始窗口、全屏或直播帧裁切到 `1280x720` 逻辑画布；支持自动 16:9、原始画面和用户手动框选。
- `blackflow-recognizer.mjs`：Canvas 像素分析，输出彩色图标与空地圆点锚点、玩家高亮候选、行动力数字候选、加工品槽位和构造排名。
- `construction-matcher.mjs`：用已载入的固定构造进行候选排名，不会把部分画面强行认定为唯一构造。
- `video-observation-tracker.mjs`：窗口监控时按固定槽位逐帧补全节点，独立确认玩家移动，并在大型画面变化确认后开启新会话。
- `observation-stabilizer.mjs`：保留的旧版完整观察稳定器，仅供兼容和回归测试使用。
- `contracts.mjs`：稳定数据结构、归一化区域和置信度约定。

加工品名称、中文节点文字、楼层文字和完整空地/道路拓扑仍需后续加入经授权的模板或 OCR 模型。所有结论应连续帧稳定并由用户确认后才可应用到模拟器。
