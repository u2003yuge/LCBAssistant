# 干员动画素材

每个干员使用一个独立目录，目录名作为 `config/assets.json` 中 `operators` 的键。建议至少提供以下文件：

```text
avatar.png
default.webm
interact.webm
move.webm
relax.webm
sit.webm
sleep.webm
special.webm
```

路径均相对于 `assets/`。`relax.webm` 会循环播放，其余动画播放结束后自动回到 relax。新增干员后，在 `config/assets.json` 增加同名条目即可，界面会自动出现在“当前干员”选择框中。
