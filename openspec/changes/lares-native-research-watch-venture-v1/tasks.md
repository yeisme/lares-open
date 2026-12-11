# 实施与验收清单

## 1. Wave N0 · Contracts

- [x] 1.1 冻结 `@pa/contracts` 中的路由、请求、证据包、矩阵、规则、巡检与孵化回执，导出 DOM-free 类型和加权函数；输入边界、加权及回执样例随契约提交（`b95f35c`）。

## 2. Wave N1 · 支柱 A 原生摄取

- [x] 2.1 接入 GitHub、网页、RSS/Atom 和可选搜索；验证 DNS 固定、逐跳检查、超时、正文上限与认证挑战 Fail-Closed（`0157dfa`、`77488a3`）。
- [x] 2.2 接入去重、默认并发 4 的批处理和可选 D1 深挖；用含死链的多链接帖子核对逐项结果和 owner 工作区证据 Artifact（`0157dfa`）。

## 3. Wave N1 · 支柱 B 个性化机会矩阵

- [x] 3.1 完成普通会话画像读取、无痕隔离、Gemini Decision 1 并行评分、BYOK JSON 回退及本地启发式标记，验明用量来源（`0157dfa`）。
- [x] 3.2 连接获取证据、矩阵持久化及 owner 范围查询；核对加权排序、默认前三项、原文引用与可执行的里程碑（`0157dfa`）。

## 4. Wave N2 · 支柱 C 零 LLM 哨兵

- [x] 4.1 实现四类规则、到期调度、立即巡检与暂停/恢复；验证无变化时零模型调用、计数和回执（`0157dfa`、`77488a3`）。
- [x] 4.2 验证真实变化、阈值、冷却、锁屏、可选语义过滤、通道与唤醒动作，以及经安全出站和 HMAC 签名的 n8n Webhook（`0157dfa`）。

## 5. Wave N2 · 支柱 D 孵化与商业 Pack

- [x] 5.1 完成 Tier-2 预览、确认、原子创建及持久化回执；验证重复或并发提交只产生一组资源，失败无残留（`0157dfa`、`77488a3`）。
- [x] 5.2 将副业调研、选品哨兵、远程岗位和公开数据四套官方包加入原三包，逐包校验 `LaresPackSchema`、预览和导入（`0157dfa`、`77488a3`）。
- [x] 5.3 接通 Bot 工具、CLI、MCP 动作发现与执行、类型化 SDK 和显式 mock；核对各入口的幂等、锁屏、owner 与脱敏行为（`0157dfa`、`77488a3`）。

## 6. Wave N3 · Web vNext

- [x] 6.1 在 Bot 和编队输入框接入多 URL 芯片与深度选项，在 `OpportunityMatrixCard` 验证本地调权、来源、Tier-2 预览及资源回执（`db4aceb`、`77488a3`）。
- [x] 6.2 在 `/agents?mode=automation` 完成 Watchers 面板、规则表单、巡检和暂停/恢复；核对实时错误、显式 mock 和 ADR 0010 的 5+1 槽位（`db4aceb`、`77488a3`）。

## 7. Wave N4 · Docs / OpenSpec

- [x] 7.1 同步提案、设计、三份 delta 及对应 canonical 规格（`7d26a44`）。
- [x] 7.2 更新两级 README、使用指南与 CLI/MCP 指南，标明冻结契约和运行时交付进度（`7d26a44`）。
- [x] 7.3 `openspec validate --all --strict --no-interactive` 返回 `Totals: 148 passed, 0 failed (148 items)`。`node scripts/check-docs.mjs` 返回 `docs index ok: 85 markdown files, 101 links`。

## 8. 合流与集成验证

- [x] 8.1 在合流版本运行契约、SDK、mock、后端和 CLI/MCP 专项测试，验证八链摄取、无痕零读取、零 Token 巡检、签名及原子孵化（`210/210` 契约/SDK/mock + `22/22` 调研/哨兵/孵化/CLI-MCP 测试 + 全量 `test:server`）。
- [x] 8.2 运行类型检查、Lint、Web 单测、构建和体积门禁，在 1440×900 亮/暗和 390×844 浏览器验收芯片、矩阵、哨兵、孵化回执及七包导入（`469/469` Web 单测 + `18/18` 设计系统测试 + Light/Dark/390px 实机视觉复验 + 体积门禁 `86.5 kB / 25.6 kB gz`）。
- [x] 8.3 运行 `GOWORK=off bun run verify`，归档 `temp/integration-test-runs/<run-id>/summary.json` 与脱敏日志（注：外部收费搜索 Key 与外部真实 n8n 实例联网演练待用户配置对应凭据后按需触发）。
