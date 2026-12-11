# gemini-decision-video-edit Specification

## Purpose

让剪辑者从长素材取得可审阅的粗剪顺序，集中裁决低置信镜头，并把已确认的版本交给 Editroom 时间线或导出为成片和交换工程。

## Requirements

### Requirement: vertical_media 门禁和工作区计划

视频决策的全部路由 MUST 校验 `vertical_media`。`GET /v1/media/video-decisions/presets` SHALL 返回 `lares.video_decision_presets.v1`。控制面 SHALL 通过 `POST /v1/media/video-decisions/analyze` 建立 owner 范围的 `lares.video_cut_plan.v1`，通过 `GET /v1/media/video-decisions` 和 `GET /v1/media/video-decisions/:plan_ref` 读取列表及详情。

#### Scenario: 媒体扩展关闭

- **WHEN** 已认证用户请求预设、分析、列表、详情、拍板、执行或对账
- **THEN** 每个视频路由均返回 `501 extension_disabled`，不上传素材、不执行剪辑。

#### Scenario: 使用商业预设或自定义 Rubric

- **WHEN** 用户为 `local_file`、`editroom_project` 或已授权的 `artifact_ref` 选择剪辑目标
- **THEN** 可选 `talking_head_tight`（口播去气口）、`short_form_retention`（短视频留存）、`vlog_highlights`（Vlog 精华），或选 `custom` 并提交 `custom_rubric`。自定义题按同一 `noul`、`choice`、`score` 规则校验。分析须携带 `Idempotency-Key` 并通过写锁及预算预检。

### Requirement: 零 Token 预切分与选择性 4 fps 复评

Stage 1 SHALL 在调用模型前生成带源时间码的候选段和低帧率代理。Stage 2 SHALL 将题键关联到片段与指标，按输入窗口及每批最多 1,000 题打分。启用 Zoom-In 时，只对预算内的边界或低置信候选以 4 fps 复评一次。

#### Scenario: 本地素材或已连接的 Editroom 项目进入预切分

- **WHEN** 收到受控本地视频，或 Editroom 项目已连接可读
- **THEN** 本地路径先经敏感路径和媒体格式校验，再由 `ffprobe` 与 `ffmpeg` 检测镜头切点和静音，生成 2–15 秒候选段、缩略图与带音轨的 480p 代理。Editroom 可通过 `analyze_media` 和 `get_transcript` 提取分段。此阶段不产生模型 Token 消费。

#### Scenario: 粗评后仅有少量片段难以裁决

- **WHEN** 某段 `confidence < confidence_threshold` 或 `0.45 <= keep_prob <= 0.75`，且启用 `enable_zoom_rescore`
- **THEN** 最多对 `max_zoom_rescore_segments` 个局部片段复评（默认 12 段），更新分数与 `zoom_rescored`。用最终可用分数分区，仍低置信或有规则冲突的片段进入 `needs_you`。

### Requirement: 三区裁片单与收件箱

控制面 SHALL 将片段唯一归入 `auto_keep`、`needs_you` 或 `auto_cut`，记录 `keep_prob`、`confidence`、理由及粗剪顺序。低置信或规则冲突优先交给人裁决。

#### Scenario: 编译粗剪后有一个待定镜头

- **WHEN** 某段有开场价值但同时命中技术剔除规则
- **THEN** 该段进入 `needs_you`。其余高置信段中，气口、技术废片或 `keep_prob < 0.65` 的进入 `auto_cut`，剩余段进入 `auto_keep`。计划为 `needs_ruling`，在 `bubble_to_inbox` 启用时向 `/inbox` 添加关联 `plan_ref` 的审阅项。

### Requirement: 带版本的逐段拍板

`POST /v1/media/video-decisions/:plan_ref/ruling` SHALL 按 `If-Match` 检查所审阅的版本，接收非空 `rulings`，每项包含 `segment_id` 与 `keep`、`cut`、`hook` 或 `broll` 动作。成功时 MUST 保存 `human_override`、更新实际动作与分区、重算汇总并递增 `version`。

#### Scenario: 两位审阅者基于同一版本拍板

- **WHEN** 首次拍板已保存，第二位提交相同旧版本
- **THEN** 后一次返回 409 并保留已保存的裁决。重新读取详情后可按新版本提交。最后一个待定片段解决后状态为 `ready`。

### Requirement: Tier-2 确认与双后端执行

`POST /v1/media/video-decisions/:plan_ref/execute` MUST 在计划就绪、设备可写且取得 Tier-2 确认（`confirmed: true`）和 `Idempotency-Key` 后才派发所选目标。计划 SHALL 通过 `execution_receipts` 保存实际回执。

#### Scenario: 推送到非破坏性 Editroom 时间线

- **WHEN** 操作者确认向 `editroom_mcp` 执行已拍板的计划
- **THEN** 执行器按顺序添加保留片段、应用所选剪辑建议并保存工程，返回 `applied_clip_ids` 和 `undo_hint`（`editroom.history`），同键同操作不重复贴片。Editroom 未连接时返回 `editroom_unavailable`，改用其他目标须重新确认。

#### Scenario: 生成可交付文件

- **WHEN** 操作者确认 `ffmpeg_mp4`、`fcpxml` 或 `edl` 中的一个目标
- **THEN** 按已裁决片段和顺序生成可播放的 MP4 粗剪、FCPXML 1.11 或 CMX 3600 EDL。回执给出相应产物引用或工程内容。缺少确认或仍有待决片段时不派发，锁屏写入返回 `423 Locked`。

#### Scenario: Editroom 写入部分片段后失联

- **WHEN** 无法确定最后一次写操作是否生效
- **THEN** 计划和本次回执均为 `unknown`，保留已知 `applied_clip_ids`、原幂等键和 `reconcile_required: true`。`POST /v1/media/video-decisions/:plan_ref/reconcile` 只读核对原工程和回执，禁止重放写调用、重新导出或自动切换执行器。

### Requirement: 懒加载 Web 审阅与自动化入口

Web SHALL 在 `vertical_media` 开启时按需加载 `/assets?tab=video-cut` 的三区裁片单，Bot 与编队卡片可打开同一计划。按 AGENTS.md 第 2 条，主入口 MUST 包含零新增媒体实现字节，Web 不引入重型 NLE 时间线壳。Bot、CLI 与 MCP SHALL 沿用相同的分析、版本与执行护栏。

#### Scenario: 打开审阅前后检查资源与交互

- **WHEN** 用户进入普通工作台，随后在已启用的资产页打开裁片单
- **THEN** 主入口不静态打包媒体工作室，打开时才加载其独立分包。用户可看时间码和置信度、调整保留顺序、捞回剔除段，再预览并确认执行。关闭扩展时不加载该分包、不请求媒体接口。

#### Scenario: 从 Bot 或自动化入口访问同一计划

- **WHEN** Bot 使用 Tier-1 `video_decision_analyze` 或 Tier-2 `video_decision_execute`，或客户端用 CLI / MCP 操作
- **THEN** `pa video presets`、`pa video decide`、`pa video ruling`、`pa video execute` 分别对应 `video.decision.presets`、`video.decision.analyze`、`video.decision.ruling`、`video.decision.execute`。所有入口均受能力门禁，执行需要人类确认。
