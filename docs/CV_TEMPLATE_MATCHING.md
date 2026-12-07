# 节点局部模板检索

本模块用于把黑流树海截图中已定位的节点小区域，与 `assets/nodes/node_color/` 及 `assets/recognition/player/` 的项目内素材进行传统计算机视觉复核。它只读取截图和项目素材，不会向游戏、直播软件或操作系统发送输入。

## 流程

1. `recognition/blackflow-recognizer.mjs` 先把游戏画面统一到 `1280x720`，按楼层排名有限构造，并把最高候选展开成完整固定网格。
2. `app.js` 只为正式固定节点生成约 `116x116` 的 ROI，不进行全屏乘以全素材的暴力检索。
3. Electron 桌面壳通过 `lcb:match-node-templates` 验证数据 URL、候选 ROI 和相对素材路径。允许的模板路径仅限节点目录与玩家识别目录。
4. `recognition/native/opencv_orb_matcher.py` 作为常驻 JSON Lines 进程缓存模板描述子；每帧最多使用 8 个 worker 对 ROI 并行执行 ORB、`BFMatcher(NORM_HAMMING)`、Lowe ratio 和 RANSAC `findHomography`。
5. 一个 ROI 最多保留一个内点数最高的模板结果。调用方可以把该结果与中文 OCR 和固定构造语义联合确认，不能只凭单次低分图片匹配自动改写地图。

透明 PNG 模板会先按 alpha 通道合成到深色背景再提取描述子，避免透明区残留 RGB 干扰 ORB。`playerFocus` 与 `playerCursorTip` 是当前位置专用模板；共享光环必须与白色轮廓联合，`cursor_tip.png` 的 “YOU ARE HERE” 作为独立强证据。已确认位置不会被后续单帧候选覆盖。

## 运行时与回退

`tools/build_cv_sidecar.ps1` 在项目内临时虚拟环境安装 `recognition/native/requirements.txt`，再用 PyInstaller 生成 `desktop/bin/lcb-orb-matcher.exe`。该二进制是构建物，不提交到 Git；`npm run dist` 会先执行该构建，并由 electron-builder 将二进制放入 `resources/cv/lcb-orb-matcher.exe`，同时将节点模板复制到 `resources/cv/assets/nodes/node_color/`。发布版优先且只运行该受控 sidecar，不依赖终端用户安装 Python。

开发模式下，Electron 优先调用受控 sidecar，未构建时才尝试 Python 原型；没有 `cv2` 时安全返回 `Canvas 回退`。普通网页预览会加载项目内 `assets/vendor/opencv.js`（OpenCV.js 5.0.0 WebAssembly），在浏览器中执行同一套 ORB、Hamming BFMatcher、Lowe ratio 和 RANSAC `findHomography` 流程。网页只对固定网格提出的最多 40 个节点 ROI 进行匹配，模板描述子按页面会话缓存；首次调用包含 WebAssembly 初始化和模板预计算，后续帧复用缓存。若浏览器构建缺少 ORB/BFMatcher/findHomography 或资源加载失败，面板明确显示 `Canvas 回退` 及原因，不会把启发式结果伪装成 ORB。桌面控制台通过 `lcb:cv-runtime-status` 显示真实运行时：`bundled-sidecar`、`python-development` 或 `unavailable`；网页运行时显示 `browser-wasm`。

0.10.6 已重新构建常驻协议侧车。双帧自匹配验证中，首帧准备模板约 492ms，第二帧复用缓存约 4.7ms；8 个 ROI 请求返回 `workers: 8`。发布包必须同时包含侧车、节点模板和 `resources/cv/assets/recognition/player/`。

识别控制台的“检测耗时”会显示本帧引擎、端到端总时间和模板阶段时间，例如 `OpenCV ORB · 总计 61 ms · 模板 27 ms`；“节点匹配算法”同时显示算法和实际运行时。回退时会明确显示 `Canvas 回退`，避免把启发式结果误报成 ORB 结果。通过 `>=6` 个 RANSAC 内点和 `>=0.25` 内点比例的匹配会以候选置信度写入固定网格，但不覆盖 OCR 已确认语义。
