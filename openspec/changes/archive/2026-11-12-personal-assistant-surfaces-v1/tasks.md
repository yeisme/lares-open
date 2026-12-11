# Tasks: personal-assistant-surfaces-v1

## 1. 工程治理与 UI 规格冻结

- [x] 1.1 [PHASE: FRONTEND] [owner: client/personal-assistant] 建立 Bun workspace、`AGENTS.md`、本地 OpenSpec 与根级技能 profile；Dependencies：无；Verification：`scripts/skills.sh profile validate client/personal-assistant` exit 0；Failure recheck：核对 `AGENTS.md` runtime-skills 区块与 profile 一致性。
- [x] 1.2 [PHASE: FRONTEND] [owner: client/personal-assistant] 编写 `docs/design/web-workbench-ui-spec.md` 冻结冷静个人助理工作台语义 Tokens、六大路由模式、组件树、交互控件清单与动效契约；Dependencies：1.1；Verification：检查文档包含全部六个路由、视口断点、键盘与视觉黑名单。

## 2. 共享客户端包实现

- [x] 2.1 [PHASE: FRONTEND] [owner: client/personal-assistant/packages/contracts] 实现 `personal-assistant.v0.1` 与 `assistant.*.v1` 类型、错误码映射及未知枚举 fail-closed Zod 解析器；Dependencies：1.2；Verification：`bun run test:unit` 契约单测全绿。
- [x] 2.2 [PHASE: FRONTEND] [owner: client/personal-assistant/packages/client-core] 实现纯函数投影状态机、Snapshot/SSE 游标恢复、`event_id`/`revision` 去重、审批 digest 绑定守卫、锁屏脱敏选择器与安全 UI 偏好存储；Dependencies：2.1；Verification：`bun run test:unit` 状态机单测全绿。
- [x] 2.3 [PHASE: FRONTEND] [owner: 原 BFF 客户端] 实现原生 `fetch` + SSE 客户端、`Idempotency-Key` / `If-Match` 头封装与显式 `?mode=mock` 契约派生场景引擎；Dependencies：2.2；Verification：MSW/Mock 场景切换与默认 live fail-closed 测试通过。
- [x] 2.4 [PHASE: FRONTEND] [owner: client/personal-assistant/packages/ui-kit] 实现基于 Tailwind CSS v4 `@theme` 与 Radix 原语的无障碍组件库（Button、Badge、Card、Dialog、Sheet、Tabs、StatusPill、DigestTag、EmptyBlocker）；Dependencies：1.2；Verification：`bun run typecheck` 与裸 CSS 门禁检查通过。

## 3. Web 工作台页面与壳层实现

- [x] 3.1 [PHASE: FRONTEND] [owner: client/personal-assistant/apps/web] 实现 AppShell（240px 侧栏、56px 顶栏、自适应 360px 右侧检查器/移动端 Sheet、`Cmd/Ctrl+K` 命令面板、模拟态/锁屏/恢复横幅）；Dependencies：2.3, 2.4；Verification：桌面与移动端视口切换及焦点回收测试通过。
- [x] 3.2 [PHASE: FRONTEND] [owner: client/personal-assistant/apps/web] 实现 `#/today`、`#/goals`、`#/approvals`、`#/runs`、`#/archive`、`#/safety` 六大工作台页面及交互闭环；Dependencies：3.1；Verification：组件测试验证 Tier 2 审批、Unknown 对账、承诺延期/完成、Herdr `events_lost` 恢复、档案解锁删除与 Kill-Switch 探针。

## 4. 质量门禁与脱敏集成证据

- [x] 4.1 [PHASE: INTEGRATION] [owner: client/personal-assistant] 编写裸 CSS 选择器检查脚本 `scripts/check-ui-selectors.mjs`、多视口 Playwright + Axe 测试套件（含真实 `agent/personal-assistant` 同源 BFF 全链路 E2E 联调）与 `scripts/run-verification.mjs` 证据生成器；Dependencies：3.2；Verification：`bun run verify` 全部通过并在 `temp/integration-test-runs/<run-id>/` 生成完整脱敏六件套，`openspec validate personal-assistant-surfaces-v1 --strict --no-interactive` 通过；跨端真实控制面联调状态为 `INTEGRATION_VERIFIED`。
