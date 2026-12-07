# 开发与发布工具导航

- 预览服务：`preview_server.py`、`start_preview.ps1`。网页地址为 `http://127.0.0.1:4173/`。
- 测试：`run-tests.mjs` 汇总 Node 测试；`smoke-*.mjs` 是浏览器端到端回归。
- 桌面 CV 构建：`build_cv_sidecar.ps1`、`build_desktop.ps1`。
- 发布目录维护：`packaging/update-edition.cjs` 更新已有解包版本，`packaging/zip-edition.py` 生成校验过的 ZIP。
- 素材：`process-asset-outline.mjs` 处理透明描边；`archive-unused-outlines.py` 默认只报告未引用描边，显式应用时先归档并核对哈希。
- 识别评测：`run-blind-eval-node.mjs`、`evaluate-fast-node-ocr.py` 等只用于开发评测，不在运行时导入。

查看所有领域入口见 `docs/README.md`。发行包资源白名单定义在根目录 `electron-builder.config.cjs`，不是通过复制 `tools/` 整目录构成。
