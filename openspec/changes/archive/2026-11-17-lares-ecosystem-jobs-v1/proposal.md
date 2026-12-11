# lares-ecosystem-jobs-v1：生态入口 L5 Sonora 音频纵切

- **Owner**: `agent/lares`
- **Status**: Proposed

## Why

Lares 的生态入口已经具备两段可复用但尚未接合的能力：`server/src/ecosystem/index.ts` 中的 `EcosystemDelegatorHub` 能够真实执行 Sonora CLI，并返回 `assistant.ecosystem_delegation.v1`；`server/src/media/index.ts` 则已经验证了 job 的提交、读取、对账、锁屏投影、revision 与 SSE 生命周期。前者是「有芯无壳」，后者是「有壳无芯」。如果再为生态委派器另造一套状态、重放和前端投影逻辑，会让 `unknown`、幂等和锁屏边界出现两套相互漂移的解释。

L5 第一片选择 Sonora 音频作为最小可交付纵切：它能验证生态委派器接入统一 job 壳、跨 owner 隔离、真实 CLI 的不确定结果对账以及工作台上的低风险音频入口，同时不把 DriveBridge、Pinax 或其它生态目标的参数模型提前冻结。现有 `ECOSYSTEM_DELEGATORS`、`ECOSYSTEM_READINESS_KEYS`、`READINESS_KEY_BY_DELEGATOR`、`buildAmbientHud` 与前端 `ecosystem_readiness` 已提供能力发现和 fail-closed 的基础，本变更只补齐其 job 运行面。

## What Changes

- 新增 `ecosystem-job.ts` 共享契约与 `ecosystemJobAllowedActions()`，定义 Sonora job 的稳定字段、状态、投影字段、允许动作和 `unknown` 对账语义。
- 在服务端新增 `EcosystemJobService`，以 `${owner}:ecosystem_job:${idempotency_key}` 为幂等键作用域，复用 `EcosystemDelegatorHub.delegateSonora()` 的真实执行器，并将 `unknown` 的 `call_ref` 留作对账依据。
- 增加生态 job 的 HTTP 读写入口与 SSE 事件：提交、列表、详情、对账；路由不得泄露其它 owner 的 job 或调用记录。
- 在 原 BFF 客户端 增加 HTTP transport、SSE 事件归一化和 `unknown` 只对账 API；在 `#/bots` 增加 `EcosystemActionDialog`，Sonora readiness 未就绪时 fail-closed 不渲染可执行入口。
- 增加服务端/契约/客户端单测、Playwright 端到端测试（包含 axe 与 390px 视口）以及 `bun run verify` 的脱敏证据包任务定义。

## Scope

本片只实现 Sonora 音频生态 job 的 `kind: 'read'` 纵切：查询/读取型音频能力、job 生命周期、结果引用和对账。Sonora 的实际参数白名单、CLI argv 由既有 delegator 继续作为唯一事实来源；job 服务不得复制一份 CLI 组装器。

DriveBridge 文件上传/目录读取、Pinax 笔记搜索/提案，以及其它 `delegateAnatomia`、`delegateScaena`、`delegateAuctra`、`delegateImageGeneration` 路径均留到后续切片。它们可以继续使用现有 delegator，但不应被本变更标记为已接入 ecosystem job。

## Non-Goals

- 不新建第三套媒体生命周期；不替换或复制 `MediaGenerationService`，只复用其 `projectJob` 的投影原则与 `mediaJobAllowedActions()` 的动作语义。
- 不把 ecosystem 直接并入 `server/src/media/`；媒体 job 与生态委派 job 的上游适配器、凭据边界和审计语义不同，分别保留模块边界。
- 不在本片接入 Sonora `kind: 'action'` 的写入操作，也不启用 Tier 2 的 `payload_digest` 预览→确认流程；Sonora read 不改变外部状态，不应伪造审批确认。未来任何 action 必须单独启用预览、digest、revision 与确认门禁。
- 不实现 DriveBridge、Pinax 或其它生态目标的 job UI、重试、批量编排或跨目标工作流。
- 不在锁屏时向浏览器 SSE、外部 CLI 参数或任何 artifact payload 外发音频标题、查询参数、正文或 URI；不改变既有凭据只进不出规则。
- 不自动重发 `unknown` job，不绕过能力位，不写入凭据、token 或内部 prompt。

## Success Criteria

1. Sonora read 请求可以创建一个 owner-scoped job，返回稳定的 `assistant.ecosystem_job.v1` 投影，并沿用 `queued → running → succeeded|failed|unknown` 生命周期；执行器仍由 `delegateSonora` 驱动。
2. 相同 owner、相同幂等键且 payload 相同的重放只返回原 job，不产生第二次 CLI 执行；payload 不同返回 `409 idempotency_conflict`。
3. `unknown` job 的 `ecosystemJobAllowedActions()` 只允许 `reconcile`，HTTP 与 UI 均没有 resubmit/retry；对账只更新本机记录，不再次调用 Sonora。
4. owner 隔离、锁屏脱敏、SSE 事件和 `ecosystem_readiness` fail-closed 均有可验证的契约/服务端/前端测试计划，且 Playwright 计划覆盖 axe 与 390px。
5. `bun run verify` 作为最终证据门禁执行并输出脱敏证据包；本提案只描述待执行计划，不宣称任何测试已经通过。
