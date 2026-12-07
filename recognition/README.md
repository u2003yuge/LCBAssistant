# 截图识别模块

## 调用链

窗口或图片帧进入 web-recognition-api.mjs，归一化后进入 pipeline/recognition-pipeline.mjs。识别管线组合地图构造、节点、玩家位置、行动力和 OCR 候选，再由 node-semantics.mjs 处理语义，最后交给 app.js 应用高置信度结果。

桌面窗口由 desktop/main.cjs 单帧采集；desktop/preload.cjs 只暴露白名单 API。浏览器窗口使用 Screen Capture API。连接和截图入口在 app.js 的 toggleMonitoring() 和 captureSelectedWindow()。

## 模块职责

- 来源和输出契约：web-recognition-api.mjs、contracts.mjs、node-attribute-adapter.mjs。
- 帧裁剪和 16:9 归一化：frame-normalizer.mjs、crop-geometry.mjs。
- 阶段编排：pipeline/recognition-pipeline.mjs。
- 主地图候选识别：blackflow-recognizer.mjs、construction-matcher.mjs、fixed-grid-recognizer.mjs。
- 节点名称和属性：node-matcher.mjs、node-semantics.mjs、node-attribute-adapter.mjs。
- 玩家区域与 UI 文字：player-matcher.mjs、action-point-recognizer.mjs、ocr-adapter.mjs。
- MAA 模板：icon-template-matcher.mjs、browser-maa-template-matcher.mjs、browser-orb-matcher.mjs、browser-ncc-matcher.mjs。
- 余烬和树洞：ember-grid-recognition.mjs、side-construction-state.mjs、treehole-construction-state.mjs。
- 原生实现：native/ 中的 Python/OpenCV/ONNX sidecar，由桌面主进程管理。

地图、节点语义、楼层和识别阈值配置位于根目录 config/。契约测试入口为 tests/test_web_recognition_api.mjs、tests/test_fixed_grid_recognizer.mjs、tests/test_node_semantics.mjs。窗口端到端烟测为 tools/smoke-window-snapshot.mjs。

## 边界

- 识别只根据当前截图像素和配置提供证据。
- 连接窗口不会模拟或发送游戏输入。每次手动同步读取一张截图。
- 候选、用户确认和模拟器状态应用是不同阶段。证据不足时保留现有状态并显示诊断。
- 识别 schema 需要兼容现有存档和调用方。

docs/recognition/experiments/ 保存历史研究资料，不代表当前生产实现。
