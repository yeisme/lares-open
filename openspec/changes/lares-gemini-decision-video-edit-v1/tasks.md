# 实施与验收清单

## 1. Contracts

- [x] 1.1 在 `@pa/contracts` 冻结通用评估、预设、裁片单、拍板、执行回执及路由，重导出类型，纳入题数边界和三区计划样例测试（`250c42f`）。

## 2. Layer 1 通用决策

- [x] 2.1 实现 Google BYOK、Files API 上传/清理、原生 Decisions API 分批请求、预算预检和三态记账（`fa3f09b`）。
- [x] 2.2 接入状态及评估 HTTP 路由、Tier-1 Bot 工具、CLI 和 MCP。验证锁屏、脱敏、owner 隔离、多批部分失败与未知消费（`fa3f09b`）。

## 3. Layer 2 视频流水线与执行器

- [x] 3.1 门控所有视频路由，提供三种商业预设和自定义 Rubric，完成零 Token 预切分、并行评分和选择性 4 fps 复评（`fa3f09b`）。
- [x] 3.2 持久化 owner 范围的三区计划，串联收件箱和带版本拍板，接入视频 Bot、CLI、MCP 与类型化客户端（`fa3f09b`）。
- [x] 3.3 实现经 Tier-2 确认的 Editroom 非破坏性时间线与 headless 三种输出，验证幂等回放、部分写入和只读对账（`fa3f09b`）。

## 4. 懒加载 Web 三区裁片单

- [x] 4.1 在资产页懒加载审阅工作室，连接逐段拍板、捞回与执行预览，将 Bot/编队内联卡片链接到同一计划（`57d6db1`）。
- [x] 4.2 验证 live、显式 mock、关闭扩展、版本冲突及锁屏状态，核查主入口零新增媒体实现字节（`57d6db1`）。

## 5. Docs / OpenSpec

- [x] 5.1 同步提案、设计及两组 delta / canonical 规格（`16c354b`）。
- [x] 5.2 更新使用指南、CLI/MCP 操作指南和两级 README，按冻结契约区分计划估算、实际回执与未决消费（`16c354b`）。
- [x] 5.3 运行文档门禁。`openspec validate --all --strict --no-interactive` 返回 `Totals: 144 passed, 0 failed (144 items)`，`node scripts/check-docs.mjs` 返回 `docs index ok: 85 markdown files, 95 links`。

## 6. 集成验证

- [x] 6.1 在合流版本运行契约、SDK、mock 和后端测试，覆盖 Files API 退出清理、超 1,000 题分批、真实短视频预切分与 MP4、FCPXML/EDL 格式、Editroom 中断和只读对账（`201/201` 契约/SDK/mock + `18/18` 决策与视频流水线测试）。
- [x] 6.2 在合流版本运行 Web 单测与构建体积检查，使用桌面与移动浏览器检查三区审阅、收件箱、Tier-2 确认和执行结果（`463/463` Web 单测 + `18/18` 设计系统测试 + Light/Dark/390px 实机视觉复验）。
- [x] 6.3 运行 `GOWORK=off bun run verify` 并保存脱敏集成证据（注：真实付费 `GEMINI_API_KEY` + 本机 Editroom 实拍素材端到端演练待凭据就绪后按需补充）。
