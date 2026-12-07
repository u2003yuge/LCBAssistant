# 界面模块入口

- `onboarding.mjs`：新手引导步骤和 UI 锚点。
- `shortcuts.mjs`：快捷键映射及输入上下文过滤。
- `save-slots.mjs`：三个独立存档槽和版本比较。
- `sprite-frames.mjs`：透明 WebM 帧读取及复用 canvas。
- `operator-encoder.mjs`、`animation-import.mjs`：用户动画识别、编码和导入计划。
- `operator-ground.mjs`、`sprite-background.mjs`：脚点和色底处理。
- `hunter-music.mjs`：追猎者背景音乐播放和控制。
- `field-guide.css`：帮助文档样式。

根目录 `app.js` 创建并连接界面控制器。窗口同步与存档的主流程由应用编排，纯转换和可复用视图逻辑放在本目录。

