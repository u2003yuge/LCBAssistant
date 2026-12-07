# 任务113：跨分辨率、部分可见地图与视频调度

> 最新BOSS语义入口修复见`BOSS_SEMANTIC_REVIEW_113.md`：MAA低置信BOSS候选由六类
> 完整图标与非BOSS候选共同复核，80px间距上限减少大图匹配成本；不是按楼层指定BOSS。
> 构造计算排布优化见`CONSTRUCTION_KERNEL_113.md`：保持候选和采样像素不变，
> 拆分道路坐标广播，并合批计算候选节点积分特征。最新指标以准确率文档顶部为准。
> 最新`LABEL_CASCADE_113.md`：源图紧框分级补查默认compact，保留宽输入恢复结果，
> 普通额外OCR从2825裁剪降至9裁剪；核心和低清识别率仍未提升。
> 历史宽输入实验见`SOURCE_LABEL_REVIEW_113.md`；其默认关闭描述属于旧轮，
> 后续由compact取代；其中一处被记为错误BOSS的案例已发现原机器标签与画面冲突。
> 最新疑难节点图标复核与环带消融见`CORE_RING_REVIEW_113.md`；环带增强有错认，默认关闭。
> 上轮核心实验与属性模板预计算见`CORE_SHAPE_EXPERIMENTS_113.md`，核心平均350→280ms，
> 正确数未变，新外观实验未上线。构造性能见`BATCH_GEOMETRY_SCORING_113.md`，
> 标题与局部网格见`FLOOR_GRID_EVIDENCE_113.md`。
> 在下述像素间距拟合之上，加入独立标题
> OCR、网格起点同分保留、确认楼层的局部尺度补查。6a已找回正确172.57px间距，
> 但节点语义仍有错误；正式指标使用`ACCURACY_REPORT.md`最新一节。

## 范围与证据边界

本轮实现独立像素配准、保留完整画面的归一化、六种BOSS图标二次判别、实托邦核心专项
评测接口、困难来源与图像增强回归、可恢复清理及视频调度实验。没有采用样本答案记忆。
推理只接收图片像素、随程序发布的拓扑目录、游戏图标和受控节点词表。

数据位置均相对于项目根目录：

- `../blackstream-map-reproduction-20260906/blackstream-map-reproduction-20260906/`
- `../示例/hard/`：3张无节点文字真值的图，输出预测诊断，不伪造准确率。
- `../outputs/task113-*.json`：各组原始评测，不能将不同组的百分比混为同一基线。
- `../outputs/task113-diagnostics/`：逐图实际Canny文字框、锚点、预测及JSON。

`reviewed-931`是复核原型标注，不是全字段人工金标；`complex-391`是机器候选标注，
其结果应称为与现有标注的一致率。`ideal-252`只有源/域专项标注，没有完整节点语义
金标。无真值的指标输出null，而不是0%。其中还有97张与另外两组重复，不能算新增独立
样本。数据包不含原始视频，只有抽帧，所以本轮不能证明真实窗口端到端15FPS。

## 几何与ROI

`recognition/native/frame_geometry.py`从四周寻找连续近黑填充边界；仅去掉边缘填充，
不裁掉内部遮挡。等比例缩放后补边至1280×720，保留整张可见画面，返回sourceToFrame与
frameToSource矩阵。自动网页路径也改成保留完整画面，手动框仍由用户控制。
旧预处理通过`LCB_FRAME_MODE=legacy`保留，便于消融。

`map_registration.py`先匹配MAA空节点模板；不足时补颜色连通域/Hough。利用锚点两两
距离除以1至10的整数生成间距候选，再用格网相位一致性及最小二乘拟合实际间距/起点。
不再枚举固定78到191像素的间距表。候选范围仍有图标尺寸、视口和目录最大尺寸约束，
不是对任意极小/极大缩放都已证明有效。9/11px模板仅在常规锚点不足时补充，避免微小
纹理大量误检。

完整网格优先；`LCB_PARTIAL_GRID=auto`只在无法容纳完整候选时生成截断网格。`1`为
全量部分网格实验，`0`关闭。出屏格子不做负证据；出屏道路不把端点裁到边界后重复采样。
评分包含visibleFraction，严重截断或Top2分差不足仍标记ambiguous。内部UI遮挡尚不能
全部准确分割，不能声称已恢复被挡住的节点或唯一判定所有局部构造。

构造仍为Canny/距离变换道路证据、节点占用和锚点覆盖联合排名。新registered_geometry
一次广播所有道路采样点，缓存的是静态拓扑单位坐标，不是历史截图结果。

## 节点属性

普通节点仍使用Canny文字紧框和MAA PaddleOCRv3批量识别；识别器没有读取同名Markdown。
透明图标属性由`node_attributes.py`单独处理：alpha-aware weighted zero-mean NCC。
计算加权均值、加权方差和相关项，透明像素的RGB不参加统计，防止黑色填充污染评分。

六种BOSS同时竞争，不通过楼层直接指定答案：

| bossId | 游戏素材 |
|---|---|
| shdbjg | icon_battle_mid_boss_shdbjg.png |
| shsgzd | icon_battle_mid_boss_shsgzd.png |
| shwksc | icon_battle_mid_boss_shwksc$0.png |
| cadejo | icon_battle_boss_cadejo$0.png |
| shchmr | icon_battle_boss_shchmr$0.png |
| shorbb | icon_battle_boss_shorbb$0.png |

仅对OCR判为险路恶敌的节点执行，输出bossId/status/margin/candidates及真实匹配框。
低分或低margin为unknown/ambiguous。界面通过node-attribute-adapter.mjs消费确认结果。
基础集只有前四种的366个标注，不能把四类实测结果称为六类全通过。

实托邦核心实验通过`recognizeCore=true`开启；全节点独立扫描weather_eye_main素材，
不再把“必须先识别成紧急作战”当作核心候选的前提。低透明度外围枝纹采用环带支持，
第一次直接灰度RGB模板在246个核心上为0命中，已停止该策略；后续使用PNG alpha作为
形状模板，将透明间隙也作为负形状证据，对原图高通残差和Canny边缘分别匹配并融合。
50张专项抽样命中21/48（43.75%），串行552ms、四线程391ms，结果相同。该模块仍不够
准确，属于实验而非生产默认。节点小框新增尺度归一证据回查，100图多命中5个节点。
输出coreDetection供评测；原有紧急节点启发式保留兼容，但不冒充专项模板判别证据。
当前为实验模块，需以专项结果决定是否用于自动同步，不能仅因返回Top1就移动核心。

## 评测与消融

```powershell
desktop/bin/.build/venv/Scripts/python.exe tools/evaluate-blackstream-reproduction.py ../blackstream-map-reproduction-20260906/blackstream-map-reproduction-20260906 --output ../outputs/task113-reviewed-full.json
desktop/bin/.build/venv/Scripts/python.exe tools/run-robustness-suite.py
desktop/bin/.build/venv/Scripts/python.exe tools/diagnose-recognition-113.py ../示例/hard ../示例/6a.png --core
desktop/bin/.build/venv/Scripts/python.exe tools/benchmark-video-gate.py ../示例/3j_8.png
```

suite串行运行complex、ideal、50张均匀抽样的原图/黑边/640宽低清/亮度/矩形遮挡。
固定样本索引只属于评测层，不传入推理。构造按有效槽位及道路拓扑映射字母，不以编号
顺序猜测。错节点同时计FP和FN；复杂组模板读取target_template_id，JSON专项读取records。
专项只对sourceVisibility=visible且sourceSlot已确定且无structureIssue的记录计源位置。
ordinary source与hope种类保存在逐图记录，后续应分别分析。

节点完整真值准确率和遮挡增强“中心未被测试遮罩覆盖”的准确率分开报告；后者不代表
文字框全部可见，也不代表真实UI遮挡已获得逐像素金标。耗时区分native.process和包括
源图解码/归一化/PNG编码的pipelineMs；均不包含窗口采集与UI绘制。冷启动首帧仍在统计内。

已尝试的100图消融：保留完整图首轮构造98%、节点97.61%；无条件加入小模板降至构造84%，
故撤回；全量部分网格96%，故改为按需回退；按需版本构造99%、节点97.96%，BOSS36/37。
逐条原始结果保留在外层outputs。正式全量数字见ACCURACY_REPORT，抽样不替代全量。

## 视频方案

当前desktop/main.cjs每次调用desktopCapturer.getSources生成thumbnail，再toDataURL，
经过JSON/PNG传给常驻Python。单张识别约200ms也只代表约5FPS，不可能等同于15FPS。

推荐分层改造：

1. 一次授权选择窗口，通过Electron桌面捕获/MediaStream建立常驻视频流；Windows原生替代
   为Windows Graphics Capture或Desktop Duplication。不可偷偷选择其它窗口。
2. 视频帧带sourceId/sequence/timestamp，容量1的最新帧队列；上一帧未完成时丢弃旧待处理帧，
   不能无限排队。二进制像素/共享内存替代PNG+Base64后再测端到端。
3. 关键帧执行完整配准/构造/OCR；普通帧检测场景平移和变化区域，只复核受影响节点。
4. 玩家、行动力每帧独立读取；新节点、未知、歧义、加工品改变、地图移动、窗口切换、
   分辨率变化和超时全部触发重新识别。不要共享样本文件名或标注。
5. 连续帧确认后才输出player-move事件；丢帧导致跨越多个节点时请求确认，不补造中间路径。

video_frame_gate.py是调度实验，不持有节点答案；低分辨率absdiff分块、phaseCorrelate
检测平移、最长1秒全量刷新。它始终要求独立读取动态字段，不产生移动事件。benchmark
使用300张合成移动小块帧，测调度开销而非OCR或真实窗口帧率。动态光效、弱变化和缩放
还需录像验证。未来时序会话缓存必须与独立单帧评测完全分开，停监控即清除。

官方资料：

- https://www.electronjs.org/docs/latest/api/desktop-capturer （本轮HTTP200核对）
- https://learn.microsoft.com/en-us/windows/win32/direct3ddxgi/desktop-dup-api （本轮HTTP200核对，含dirty/move rectangles）
- https://learn.microsoft.com/en-us/windows/uwp/audio-video-camera/screen-capture
- https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/requestVideoFrameCallback
- https://docs.opencv.org/4.x/d7/df3/group__imgproc__motion.html （phaseCorrelate官方页，本轮访问403，未假称已读取）
- https://docs.opencv.org/4.x/df/dfb/group__imgproc__object.html

## 清理与发布

archive-root-temporaries.py先列出git未跟踪且仅位于根目录的指定调试文件，确认后可恢复
移动到外层outputs/temporary-archive。任务113移动72个文件，共3,889,485字节至
`../outputs/temporary-archive/20260907-013723/`，manifest含大小和SHA256。没有永久删除。
模型、数据集、项目outputs、.build、用户素材均保留。本轮不出安装包；新增核心素材目录
已加入未来打包配置，但尚未验证新的冻结产物，不声称已在现有安装包生效。
