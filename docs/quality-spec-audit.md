status: draft
owner: agent/lares
updated: 2026-11-22
openspec: —

# OpenSpec 剩余任务清账审计

> 历史快照：本文记录 2026-11-21 早前指定 8 个 change 的 14 项审计结果。18 项全量裁决、Agent Team UX 关系与拆分后的可执行剩余条目以 docs/design/spec-status-2026-11-21.md 为准。

> 审计日期：2026-11-21。范围是 8 个指定 change 中原有的 `- [ ]` 项。判定规则：有可定位实现与测试证据才标记“已实现”；已砍能力只保留在对应 proposal/design 的“已砍范围”，不占未完成清单；没有完整证据的项目保留未勾，并记录依赖与阻塞。本文不把局部测试、mock 或已有单元测试冒充 live/生产验收。
>
> `待确认` 表示当前仓库证据不足以宣称完成，属于“真未做/验收未完成”，不是通过状态。

## 汇总

| change | 原未勾项 | 已实现 | 已砍/作废 | 真未做/待确认 | 结论 |
|---|---:|---:|---:|---:|---|
| `lares-executor-adapters-v1` | 1 | 0 | 0 | 1 | scoped token 的生产 adapter 接线与进程级隔离仍缺 |
| `personal-assistant-async-orchestration-v2` | 2 | 0 | 0 | 2 | recovery 记录接线、live proxy/Herdr 验收仍缺 |
| `personal-assistant-desktop-first-run-v1` | 1 | 0 | 0 | 1 | 真实 WebView + remote server walkthrough 未做 |
| `personal-assistant-intranet-mvp-v1` | 1 | 0 | 0 | 1 | trusted proxy identity live 验收未做 |
| `personal-assistant-public-face-v1` | 1 | 0 | 0 | 1 | 真实 image build / compose up 未做 |
| `personal-assistant-social-workos-backend-v2` | 2 | 0 | 0 | 2 | Tier 2 writeback 与 live integration 仍缺 |
| `personal-assistant-social-workos-surfaces-v2` | 1 | 0 | 0 | 1 | A/X 实际交互及部署后 SSE 回放仍缺 |
| `lares-page-plugin-v1` | 5 | 4 | 0 | 1 | 1.3 的卸载仍明确显示暂不支持 |
| **合计** | **14** | **4** | **0** | **10** | 不以数字好看为目标 |

本次没有把任何原未勾项判为“已砍/作废”。已有 Hermes 决策留在相关 change 的 proposal/design「已砍范围」中；包含真实剩余依赖的复合任务没有因其中一部分被砍而整体删除。

## 逐项判定表

| change | 项号 | 判定 | 证据 / 依赖 / 阻塞 |
|---|---|---|---|
| `lares-executor-adapters-v1` | 2.4 | 真未做 / 待确认 | `tasks.md:23` 已有本地 ACP boundary 测试证据，但现有 adapter 启动链路尚未按 Run 注入并绑定 scoped gateway token，且没有生产 adapter 的进程级网络隔离证据。依赖 Run token 注入、revoke/settle 生命周期接线和真实 adapter boundary 测试。保留未勾。 |
| `personal-assistant-async-orchestration-v2` | 合同与迁移第 3 项 | 真未做 / 待确认 | `tasks.md:7`：PostgreSQL restart recovery 有 disposable 证据，但尚未接入本 change 正式 recovery 记录；proxy identity 只有 `server/tests/auth.test.ts:10-18` 的本地语义测试，缺可信反代身份注入与 live SSE 恢复验收。保留未勾。 |
| `personal-assistant-async-orchestration-v2` | 验收第 3 项 | 真未做 / 待确认 | `tasks.md:30`：`server/tests/run-event-spine.test.ts:63`、`server/tests/herdr-core.test.ts:143` 有本地 Herdr disconnect/reconcile 覆盖，但任务明确标记 `INTEGRATION_PENDING`，没有 live Herdr socket disconnect/reconcile 证据。PostgreSQL operator gate 不是该缺口的替代证据。保留未勾。 |
| `personal-assistant-desktop-first-run-v1` | 3.2 | 真未做 / 待确认 | `tasks.md:15`、`proposal.md:16` 明确写明未在真实 MyGo WebView 或 deployed server 验收。`desktop/README.md:7-16` 只有合同和说明，不能替代真实 walkthrough。依赖真实 WebView、remote server、可记录的集成证据。保留未勾。 |
| `personal-assistant-intranet-mvp-v1` | 2.3 | 真未做 / 待确认 | `tasks.md:12`：PGlite session 与 Vite 4248 / 28878 的 `dev_owner` 路径已有证据，但 `PA_AUTH_MODE=proxy` 的可信反向代理身份注入仍待实测。依赖真实 trusted proxy 与 live Web 工作台垂直切片。保留未勾。 |
| `personal-assistant-public-face-v1` | 3.5 | 真未做 / 待确认 | `tasks.md:16`：真实 image build 与 `docker compose up` 尚未执行，任务依赖网络拉取镜像。已有 Dockerfile/Compose 静态文件或本地脚本检查不等于真实镜像/启动验收。保留未勾。 |
| `personal-assistant-social-workos-backend-v2` | 1.8 | 真未做 / 待确认 | `tasks.md:10`：owner-scoped `social.canvas.proposal` SSE refs/counts event 已补，但 Tier 2 writeback 明确仍 pending。依赖后端 Tier 2 写回门的完整实现与测试。保留未勾。 |
| `personal-assistant-social-workos-backend-v2` | 1.12 | 真未做 / 待确认 | `tasks.md:14`：live 控制面 11/11、PostgreSQL parity 已有，但客户端 A/X 键盘交互、部署后 SSE 游标回放及 live Gateway/Herdr 仍待验收。依赖完整 live integration，不因局部 11/11 勾选。保留未勾。 |
| `personal-assistant-social-workos-surfaces-v2` | 6.4 | 真未做 / 待确认 | `tasks.md:32`：已有 live HTTP accept/reject 和 11/11 证据，但实际 A/X 键盘交互与部署后 SSE cursor replay 仍待实测。依赖指定 live Playwright 命令及部署后回放环境。保留未勾。 |
| `lares-page-plugin-v1` | 0.5 | 已实现 | `server/src/plugins/index.ts:46-99` 的 `filterPageSlotData` 按 manifest permissions 过滤且拒绝未知权限；`server/tests/page-plugin-permissions.test.ts:33-54` 覆盖未授权字段不注入、授权字段保留和非法权限。提交 `09449f9`。 |
| `lares-page-plugin-v1` | 1.3 | 真未做 / 待确认 | `apps/web/src/pages/office/PluginSandboxFrame.tsx:92-140` 与 `apps/web/tests/e2e/page-plugin-management.spec.ts:31-52` 已覆盖列表、启停、隐藏/恢复和卸载二次确认，但测试最终断言 `暂不支持卸载` 且行仍在；因此卸载能力尚未完成。依赖控制面卸载接口、状态更新和不可逆操作验收。保留未勾。 |
| `lares-page-plugin-v1` | 2.4 | 已实现 | `apps/web/tests/e2e/page-plugin-sandbox.spec.ts:21-63` 覆盖宿主 `lares:data-feed`、插件 `lares:intent`、非法方向消息丢弃和权限过滤；`apps/web/src/pages/office/PluginSandboxFrame.tsx:43-62` 校验消息来源与 envelope。提交 `0e027d0`。 |
| `lares-page-plugin-v1` | 3.2 | 已实现 | `apps/web/tests/e2e/page-plugin-apparatus.spec.ts:27-59` 覆盖工作组导航、390 宽无溢出、sandbox 属性和 light/dark serious Axe；fixture 为 `fixtures/plugins/lares-example-apparatus-lab/page.html`。提交 `0e027d0`。 |
| `lares-page-plugin-v1` | 4.2 | 已实现 | 2026-11-21 实际执行：`cd ~/workplace/yeisme-agent/agent/lares && ~/.bun/bin/openspec validate --all --strict --no-interactive`；真实输出末行：`Totals: 124 passed, 0 failed (124 items)`。本次完整输出包含所有 change/spec 的 `✓` 行，未使用“已通过”替代真实输出。提交前再次执行并把输出原样记录在该任务行。 |

## 已砍范围追溯

本次未把任何原未勾项直接判为已砍。已存在的 Hermes 决策继续按以下规则处理：

- `personal-assistant-async-orchestration-v2/proposal.md:26-31`、`design.md:92-94`：主人于 2026-11-19 决定不对接 Hermes；Hermes `/v1/runs`、timeout/409/stop/reconcile 和 Gateway WebSocket attach 从该 change 的未完成清单移除，替代路径为 Herdr + ACP；PostgreSQL recovery、Herdr disconnect/reconcile、proxy identity 等真实缺口仍保留。
- `personal-assistant-social-workos-backend-v2/proposal.md` 的「已砍范围」记录本次追溯：主人于 2026-11-19 决定不对接 Hermes；Hermes client、Hermes live dependency 和旧 Hermes 验收不属于该 change 的实现依赖。替代为 Herdr + ACP / owner-scoped SSE。任务 1.12 只保留尚未完成的 A/X、部署后 SSE cursor replay 和 live Gateway/Herdr 验收，不再把 Hermes 当作未完成项。

## 审计边界

- 本审计只修改 OpenSpec 与 docs，不把实现性缺口迁移到 frontend/server 代码中。
- `待确认` 不代表已通过；下一次交付必须补齐任务中列出的 live、生产或部署证据后才能勾选。
- 没有截图路径：本轮全部证据均为仓内路径、测试文件、提交 SHA 或真实命令输出。
