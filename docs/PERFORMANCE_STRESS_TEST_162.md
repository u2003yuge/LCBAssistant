# 动画压力测试记录（任务 162）

## 测试范围

使用网页工作台的命令控制台连续提交地图、追猎者、干员和调试标记指令，覆盖：

- `operator interact`
- `hunter select c8`
- `map set 3a/3b/3c/3j`
- `area set r3c4 12`、`area clear`
- `marker random`、`marker clear all`
- `reset`

本轮批量尝试 520 条指令。浏览器自动化连接在长批次中超时，但页面已经实际执行到 150 条完整命令（控制台 300 条输入/响应记录），随后仍可读取页面并继续交互。

## 资源观测

完成压力批次后立即读取页面媒体节点：

| 指标 | 结果 |
| --- | ---: |
| DOM `video` 总数 | 4 |
| `.hunter-video-next` + `.operator-video-next` | 0 |
| 预加载缓存视频 | 2 |
| 控制台记录节点 | 300 |

没有发现隐藏的待切换视频持续累积。预加载数量也保持在上限 12 以下。页面在压力批次结束后仍能响应辅助功能树查询，说明渲染线程没有永久卡死。

## 结论与限制

本轮验证了动画切换、地图重绘、重置和预加载淘汰路径在高频指令下不会产生未清理的 `.video-next` 节点。当前结果是短时压力结果，不能等价于“绝对无内存泄漏”：浏览器存在多个 Edge/WebView 进程，无法仅凭系统级聚合 RSS 把本页进程单独分离。仍需在目标 Electron 桌面版用 DevTools 记录 renderer RSS、JS heap、GPU 媒体进程 RSS，连续运行至少 10 分钟并覆盖页面隐藏/恢复，才能确认长期趋势。

## 下一轮建议

使用桌面 Electron 版本执行同一指令序列，每 30 秒记录一次 renderer PID 的 Private Bytes、JS heap、DOM video 数量、预加载缓存和 pending RAF/timer；在第 5、10 分钟执行一次 `reset`、追猎者变身和地图切换，观察指标是否回落或保持平台。
