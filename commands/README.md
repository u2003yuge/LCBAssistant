# 地图命令模块入口

`map-command-system.mjs` 负责命令定义、别名解析、参数解析和执行分派。业务回调由根目录 `app.js` 注入当前会话状态。

控制台 DOM、输出历史与执行入口位于 `app.js` 的 `bindCommandConsole()`、`executeMapCommand()`。具体格式见[控制台说明](../docs/COMMAND_CONSOLE.md)，测试在 `tests/test_command_*.mjs` 和 `tests/test_sample_regressions.mjs`。

