# 参考仓库学习记录

## 目标仓库

- `https://github.com/YusJade/BlackFlow`
- `https://github.com/Huangxuanming0911/black-flow-route-planner`

## 下载状态

用户已将两个仓库放在项目外层：`../BlackFlow`、`../black-flow-route-planner`。它们仅作为只读学习资料，不作为运行时依赖，也不复制到 `LCB_Assistant/`。同样，`../MaaAssistantArknights-dev-v2` 和 `../pre` 是外层参考目录。

## YusJade/BlackFlow 观察

- 定位：基于 MaaFramework 的黑流树海地图识别程序。
- 技术栈：Python Agent、ONNX Runtime、OpenCV、MaaFramework。
- 公开结构：`agent/main.py`、`blackflow_types.py`、`blackflow_onnx.py`、`blackflow_lattice.py`、`blackflow_features.py`、`blackflow_map_analyzer.py`、`blackflow_reco.py`、`blackflow_action.py`。
- 识别范围：地图节点、道路连通关系、节点类型和玩家定位；支持快捷键触发和自动缩放。
- 设计启示：Python 适合快速迭代识别 Agent，但核心项目应将识别输出标准化为稳定图模型，并为推理耗时和失败保留诊断信息。

## Huangxuanming0911/black-flow-route-planner 观察

- 定位：独立、基于屏幕的黑流树海路线规划和决策辅助工具。
- 公开结构：`src/blackflow_vision`、`config`、`data`、`integration/maafw`、`web`、`tests`、`tools`。
- README 明确强调：识别结果转图、人工可审查、行动力/加工品/节点偏好约束、可回放、只读采集、不包含自动点击。
- 识别流程包含：可变尺寸 PC 截图规范化、UI 状态分类、稳定帧去重、圆形节点检测、行列拟合、道路重建、节点语义关联、JSON/PNG 诊断输出。
- 规划流程包含：walking、加工品移动、曲折密道传送、路线候选比较和 `planner_ready` 人工确认门槛。
- 设计启示：本项目首版优先验证“完整地图画面 + 追猎模拟”，识别层应保持只读并对不确定结果停住等待确认。

## 与 Maa 实现的对比结论

MAA 的完整识别过程和源码索引见 `docs/MAA_RECOGNITION.md`。该文档补充了固定画布、模板分数图、OCR 白名单、走廊 ONNX、连通性约束和移动后 reconcile 的实现细节。

| 方向 | Python 参考仓库 | Maa BlackFlow | 本项目选择 |
|---|---|---|---|
| 原型速度 | 高，便于改特征和流程 | 中高，C++/ONNX 集成完整 | UI/规则先用轻量 Web，识别适配保留 Maa 接口 |
| 图像预处理 | OpenCV + Python | `FrameNormalizer` 统一到 1280x720 | 复用 Maa 的坐标规范化契约 |
| 网格识别 | Hough/相位投票等可调特征 | `GridReconstructor` + 模板锚点 | 业务 ID 使用楼层/行/列，不使用像素 |
| 边识别 | 路径 mask/骨架或自定义特征 | ONNX 走廊模型 + 连通约束 | 先接受已确认边，低置信度不推进 |
| 语义分类 | OCR + 图标交叉验证 | `RecognitionBridge` OCR/模板 | 统一输出类型、置信度和来源 |
| 自动操作 | 明确只读 | MAA 具备任务/控制能力 | 默认禁用，仅保留未来可选接口 |

## 学习边界

- 只复用公开设计思路、接口形状和可确认的算法事实。
- 在下载成功前不复制仓库文件，不伪造本地参考副本。
- 公开发布前审查 Maa、模型、模板图片和游戏素材的许可证。
