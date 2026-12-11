# Lares Product Closure, Fixed Notice Bar & Runtime Activation v1

## Why

Lares 已完成单人公司与全能个人管家的底座建设（Hiring/Org/BYOA、Personal Asset Hub & Steward、7 张 PGlite 持久化表、TUI 自适应去重影、Herdr × Bot 绑定与 Work 总控台），但在日常实机使用中仍有四处影响“彻底能用”的闭环断点：

1. **缺少全局固定通知栏**：审批到达、Steward 资产预警、截图失败等瞬时报错要么藏在铃铛弹层里，要么硬塞在聊天输入框底部挤压输入区；
2. **输入栏运行时与模型档位半禁用**：`RuntimeModelPicker` 将运行时选项硬编码 `disabled` 并提示“这里只看当前”，状态字典缺失导致裸露英文 `disabled`/`not_installed`/`unknown`，无基因新 Bot 无法修改模型档位，且本机已安装的外部 CLI（Codex / Claude Code / Gemini CLI / OpenCode / Ollama）未做到自动发现即启用；
3. **每日简报静态空洞**：16:22 仍显示写死的“早上好”，且未聚合真实待拍板事项、例行排班、五大资产健康摘要与活跃 Herdr 线程；
4. **跨页面闭环联动不足**：录用新员工后 Bots 列表未自动刷新直达对话、批准 Chief of Staff 计划后例行排班未同步刷新、部分页面空态仍缺少下一步可执行主操作。

## What Changes

- 新增能力 `fixed-notice-bar`：在 `AppShell` 顶部提供 36px 紧凑单行固定通知栏（可一键折叠为小胶囊），聚合待拍板/在跑 Agent/Steward 预警，接管全局 Toast 与操作回执，支持就地批准/跳转/关闭、锁屏脱敏与 MyGo 桌面胶囊徽章分级联动（遵守免打扰时段 `quietHours`）。
- 新增能力 `runtime-auto-activation`：本机外部运行时（Codex / Claude Code / Gemini CLI / OpenCode / Ollama）全自动发现即启用（探测到可执行文件或本地服务存活即标为 `ready`）；输入栏开放直接切换运行时与模型档位并持久化到当前 Bot（无基因自动补齐默认安全基因，不打断进行中的 Run、下一轮生效）；全中文化状态并隐藏未启用的模拟运行时；`/system` 提供运行时探测总览面板。
- 新增能力 `live-daily-brief`：按真实本地时段动态问候（早上好/中午好/下午好/晚上好/夜深了），正式聚合待拍板数、例行排班、五大资产健康与 7 天内到期订阅、活跃 Herdr 线程，提供一键跳转动作。
- 新增能力 `full-page-ux-closure`：全站 7 大主页面（Dispatch / Bots / Teams / Work / Assets / Fleet / System）逐页体验收口、跨页状态自动刷新与空态可执行引导清零。

## Dependencies

既有规格与契约：`lares-hiring-org-v1`、`lares-asset-hub-v1`、`lares-routines-orchestration-v1`、`lares-proactive-agent-v1`、`lares-agent-team-ux-v1`、`desktop-asset-onboarding`。

## Non-goals

- 不新增第七个主侧栏导航项（严格遵守 ADR 0001）。
- 不允许在未探测到真实可执行文件或服务存活时伪造 `ready` 状态（严格 Fail-Closed）。
- 不引入裸 CSS 选择器或硬编码 hex 颜色（必须通过 `scripts/check-ui-selectors.mjs`）。

## Owner and boundary

Owner 是 `agent/lares`（`server/src/runtime`、`server/src/brief`、`apps/web/src/app-shell`、`apps/web/src/components`、`apps/web/src/pages`、`desktop/`）。
