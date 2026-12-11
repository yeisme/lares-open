# Gemini Decision 1 评估与视频粗剪设计

## 控制面与数据边界

Layer 1 将结构化问题送到 Google 原生 Decisions API。Layer 2 负责把剪辑意图翻译为带时间码的问题，并持有 owner 范围的裁片计划。两层共享 Google 凭据、预算和记账语义，只有视频路由和 Web 媒体分包依赖 `vertical_media`。[冻结的共享契约](../../../packages/contracts/src/gemini-decisions.ts)

```mermaid
flowchart TD
    Source[本地素材或 Editroom 项目] --> Pre[Stage 1 预切分与低帧率代理]
    Pre --> Batch[Stage 2 按候选段编题]
    Batch --> Core[Layer 1 凭据与预算检查]
    Clients[Bot / CLI / MCP 通用评估] --> Core
    Core --> API[Files API 与原生 Decisions API]
    API --> Score[带题键的结果与置信度]
    Score --> Clients
    Score --> Zones[视频三区裁片单]
    Score --> Zoom[边界段局部 4 fps 复评一次]
    Zoom --> Zones
    Zones --> Review[人工拍板与版本校验]
    Review --> Confirm[Tier-2 执行确认]
    Confirm --> Editor[Editroom 工程及片段回执]
    Confirm --> Export[MP4 / FCPXML / EDL]
```

## Layer 1 请求、文件与消费

1. 控制面优先读取当前 owner 的 `byokStore.getRaw(owner, 'google')`，否则读取服务进程的 `GEMINI_API_KEY`。规范化服务地址时移除末尾的 `/openai`，保留一层 `/v1beta`。设备可写、素材授权及适用的四级预算检查通过后，由服务端用 `x-goog-api-key` 请求 `POST /v1beta/decisions`。
2. 文本和小附件可直接使用 `text` / `inline_data`。大文件走 `/upload/v1beta/files` 的可恢复上传，保存返回的 `file_name`，限时轮询到 `ACTIVE` 后才把 `file_uri` 送入评估。退出时清理本地代理，在 `finally` 中对本次已取得文件名的上传执行 `DELETE /v1beta/{file_name}`。删除失败记录脱敏告警。未知上传结果保留不确定状态。
3. 外部请求使用 `DecisionEvaluateRequestSchema`。`questions` 是带键的题目字典，每批并行 **1–1,000 题**。视频编题或批处理客户端在单批校验前切分大任务，兼顾约 200K 输入 Token 的安全窗口。保留题键，合并已返回的结果及用量。
4. 模型返回 `candidatesTokenCount = 0`。Lares 将其映射为 `usage.candidates_token_count`，已知输入记为 `usage.prompt_token_count`。冻结基准价是每百万输入 Token 0.10 美元。计划中的 `summary.estimated_cost_usd` 是估算。成功记 `ok`，确定未计费的失败记 `failed`，提交后网络中断或超时记 `unknown`。部分批次结果已知时保留小计，未知批次等待对账。三态属于消费账本。在线评估响应的 `outcome` 只允许 `ok | unknown`，确定失败走错误响应。

## Layer 2 两阶段决策

**Stage 1** 在本地零 Token 预切分。已连接的 Editroom 项目可读取媒体分析与转写。本机路径须先通过授权、敏感路径及媒体后缀校验。用 `ffprobe` 获取时长，`ffmpeg` 的 `scdet` 与 `silencedetect` 提供切点，合并为 2–15 秒候选段。每段保留源时间码与缩略图，另生成 480p、通常 1–2 fps 的带音轨代理以减少输入开销。

**Stage 2** 将时间锚点、可用转写和预设 Rubric 批量提交。保留概率 `keep_prob` 表示镜头值得保留的概率，`confidence` 表示模型对其判定的把握。启用 Zoom-In 时，仅对置信度低于阈值（默认 0.85）或保留概率在闭区间 [0.45, 0.75] 的片段截取局部视频，以 **4 fps** 再评一次（默认上限 12 段）。用最终得分和规则冲突编译分区，低置信或有冲突先进入 `needs_you`。高置信的气口、技术废片或保留概率低于 0.65 的进入 `auto_cut`，其余进入 `auto_keep`。短视频预设可将最高分的 `cold_open_hook` 放在开头。

## 审阅、执行与恢复

`VideoCutPlanSchema` 保存片段、顺序、理由、汇总与 `version`。草案可进入 `needs_ruling` 或 `ready`。默认将未决镜头以同一 `plan_ref` 冒泡至 `/inbox`。拍板携带 `If-Match`，旧版本返回 409。确认当前版本后再改。将裁决和顺序写回同一计划，使自动保留可调整、自动剔除可捞回。

Web 只在开启功能并进入 `/assets?tab=video-cut` 时通过 `React.lazy` 挂载 `VideoCutReviewStudio`。Bot/编队内联卡片显示摘要并链接原计划。三区列表、缩略图与时间码足以完成审阅，精细多轨操作交给 Editroom，符合 AGENTS.md 第 2 条。构建验收检查媒体模块只在动态分包，入口 `index-*.js` 保持低于 90 KiB raw。

`ready` 计划经 Tier-2 预览确认与 `Idempotency-Key` 后进入 `executing`。Editroom 通过 `mcpClientFor(control)` 获取连接，按需导入素材，依顺序 `add_clip`，应用转场、变速、调色或字幕，再 `save_project`，需要时 `export`。操作修改项目时间线，原素材保留。未连接时返回 `editroom_unavailable`，由操作者另选目标。Headless 后端按源入出点裁切、拼接音视频，可按目标 LUFS 归一化后注册 MP4 产物。工程交换只需按相同顺序生成 FCPXML 1.11 或 CMX 3600 EDL。

计划和回执在确认完成时分别记为 `executed` / `succeeded`，确定失败为 `failed` / `failed`。执行可能已生效时两者均标记 `unknown`。`execution_receipts` 保留原 `idempotency_key`、已知的 `applied_clip_ids` 和 `reconcile_required`。对账只读原工程、已知片段或输出产物。证据不足时继续保留未知，不重发指令或派发替代后端。
