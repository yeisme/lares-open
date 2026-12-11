# 任务清单

- [x] 1.1 [BACKEND] 无损对齐 `agent/personal-assistant/src` 拆分与运行时加固模块至 `agent/lares/server/src`，验证 `typecheck`、服务端单测与 Go 测试全绿。
- [x] 2.1 [BACKEND] 实现 `PluginHost` 双模数据库持久化、`GET /v1/steward` 就绪探针扩展、`capabilities` 能力位声明与 `demo-live` 可选预设种子及集成测试。
- [x] 3.1 [FRONTEND] 扩展 `@pa/contracts`、原 BFF 客户端、`@pa/client-core` 的日常闭环与 Lares v4 类型、API、SSE 事件及 `?mode=mock` 契约桩。
- [x] 4.1 [FRONTEND] 重构 `AppShell` 4+1 导航收敛、统一「工作」中心（融合 `TasksPage` 6 视图与 `QuestsPage`）、顶栏三区降噪、统一 `PageBar`/`Badge`/紧凑密度与中英词表对齐。
- [x] 5.1 [FRONTEND] 打通「今天」页（晨报向导联动、主动推进草稿分拣、内联队列并发抽屉）与会话日常闭环（Composer 上下文水位条、CLS=0 媒体画框、记忆溯源审阅卡、一键 Skillify）。
- [x] 6.1 [FRONTEND] 接入 `#/bots` 右栏四维 `AmbientHud`、自适应 `AdaptivePaneDeck`（分镜锚点门禁与重抽、剧本 Diff、严格 `allow-scripts` 网页沙箱）及同线程生图三选一、报价预检与视频单步对账。
- [x] 7.1 [INTEGRATION] 完成服务端/客户端/Go 测试与 1440/1024/390 明暗双主题 Playwright + Axe 零 serious/critical 验收，执行 `bun run verify` 归档六文件脱敏证据。
- [x] 8.1 [HARDENING] 评审驱动加固：Steward 路由锁屏投影（`latest_brief`/`briefs` 脱敏、`POST /v1/steward/brief` 锁屏 423）与 `StewardBriefCard` 锁屏遮蔽；`PluginHost.installPlugin` 同 key 串行化 + 临界区 `expectedRevision` 复核与插件持久化 `setWhere lt(revision)` 单调守卫；`AdaptivePaneDeck` 剧本 Hunk 与 `MultimodalMediaDialog` 错误详情锁屏遮蔽；全部附回归测试并复跑 `bun run verify`。
