# 任务119：希望的沃土受影响区域可视化

## 口径修正

希望的沃土不存在核心，只需要识别受影响区域。算法为比较区域形状仍会生成隐含的中心、距离度量和半径候选，但这些只是几何参数，不是可见核心，也不能进入核心准确率。

本轮修改 `tools/evaluate-domain-consensus-117.py`：

- 核心正确、错认和拒识仅统计 `kind=source` 的普通实托邦；
- `kind=hope` 只统计受影响节点集合的 TP、FP、FN、Precision、Recall、F1 和完整集合 exact；
- 增加 `--visual-kind hope` 和 `--visual-limit`；
- 沃土可视化只画橙色受影响节点与连通覆盖、灰色四节点间边界采样格，不画中心十字、候选核心文字或核心确认状态；
- 输出仍明确标记为 `experimental-unconfirmed`，图中不叠加真值。

## 全量结果

命令：

```powershell
desktop/bin/.build/venv/Scripts/python.exe tools/evaluate-domain-consensus-117.py `
  --compact --visual-every 1 --visual-kind hope `
  --output ../outputs/task119-hope.json
```

本轮从 ideal-252 的全部 252 张原始像素重新推理，完成后才读取标签评分；其中希望的沃土 42 张全部生成可视化。未读取图片文件名、同名 Markdown、历史预测、localStorage 或记忆库参与推理。

| 指标 | 希望的沃土区域候选 |
|---|---:|
| TP / FP / FN | 449 / 14 / 61 |
| Precision | 96.98% |
| Recall | 88.04% |
| F1 | 92.29% |
| 完整集合 exact | 22 / 42 = 52.38% |

上述是受影响节点集合指标，不是核心准确率。虽然逐节点 F1 较高，仍有 20 张没有完整命中，因此没有达到 100%。

可视化索引：`../outputs/task119-hope/index.html`。每张图的子目录包含 `affected-region.png` 和 `evidence.json`。

## 图例

- 橙色圆圈和半透明连通区域：算法预测受到希望的沃土影响的节点。
- 灰色圆圈：预测为区域外的有效节点。
- 灰色方格：在四节点之间提取 `area_tile` 边界方向证据的实际采样位置。
- 不显示十字或核心名称：希望的沃土没有核心。

## 后续重点

当前主要问题是边界只局部可见时，多个隐含中心/半径会产生近似的受影响集合。下一轮应继续研究边界局部平移对齐、每个方格的可见性权重和连续帧证据，并补充无区域负例；不能通过强制 Top-1 或使用标签中的隐含中心消除歧义。
