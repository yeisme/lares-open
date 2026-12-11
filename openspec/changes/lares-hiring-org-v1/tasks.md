# 任务：Lares Hiring, Org Governance & BYOA v1

每期独立可验证、各自在能力位后上线；不使用 `-race`。

## P0 规格与契约冻结

- [x] P0 `T-lares-hiring-spec`：冻结 OpenSpec 与 `packages/contracts/src/hiring.ts`（Candidate / TrialReceipt / OrgNode / ReportingUpdate / ByoaAdapterSchema / ChiefOfStaffPlan）。验收：`openspec validate lares-hiring-org-v1 --strict --no-interactive`；`bun test packages/contracts/tests/hiring.test.ts`；`bun run typecheck`。

## P1 招聘与面试试跑核心

- [x] P1 `T-lares-hiring-core`：建表（`assistant_hiring_candidates`、`assistant_hiring_trials`、`assistant_org_reporting`）、内置 8 个单人公司岗位 JD 模板、`HiringService`（幂等创建、只读沙箱试跑、录用联动 `BotService` 与 `BudgetService`、调岗/休眠/解雇保留历史产物）。验收：`bun test server/tests/hiring-lifecycle.test.ts server/tests/http-hiring-assets-wiring.test.ts`。

## P2 组织架构图与 Chief of Staff 拆解

- [x] P2 `T-lares-org-governance`：实现 `manager_bot_ref` 三态与环检测、`/v1/org/chart` 投影、员工绩效 ROI 只读聚合、Chief of Staff 目标拆解为《意图契约》并在审批通过后原子落盘 Routine / Staged Playbook。验收：`bun test server/tests/hiring-lifecycle.test.ts server/tests/http-hiring-assets-wiring.test.ts`。

## P3 BYOA 外部员工适配器

- [x] P3 `T-lares-byoa-adapters`：在 `server/src/runtime/` 接入标准化 BYOA 适配器（支持 Claude Code / Codex / OpenClaw / Ollama 探测、env scrub、取消升级与断线转 `unknown` 对账，不绕过预算熔断）。验收：`bun test server/tests/hiring-lifecycle.test.ts server/tests/http-hiring-assets-wiring.test.ts`。

## P4 Web 招聘大厅与 Org Chart

- [x] P4 `T-lares-hiring-web`：在 `Bots` 场景新增 Hiring Studio（选岗/试跑成绩单/录用弹窗），在 `Teams` 场景新增 Org Chart 视图与绩效卡片，在 `今天` 承接 Chief of Staff 意图契约审批。验收：`bun run --cwd apps/web test:unit tests/unit/hiring-org.test.tsx tests/unit/quests-workbench.test.tsx`；`node scripts/check-ui-selectors.mjs`。
