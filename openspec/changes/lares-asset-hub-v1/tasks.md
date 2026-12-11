# 任务：Lares Personal Asset Hub & Steward Patrol v1

每期独立可验证、各自在能力位后上线；不使用 `-race`。

## P0 规格与契约冻结

- [x] P0 `T-lares-asset-spec`：冻结 OpenSpec 与 `packages/contracts/src/assets-hub.ts`（AssetDomain / AssetRecord / AssetSummary / SubscriptionItem / StewardBrief / CleanupProposal）。验收：`openspec validate lares-asset-hub-v1 --strict --no-interactive`；`bun test packages/contracts/tests/assets-hub.test.ts`；`bun run typecheck`。

## P1 统一资产总账与四大只读采集器

- [x] P1 `T-lares-asset-registry`：建表（`assistant_asset_records`、`assistant_asset_subscriptions`、`assistant_steward_briefs`、`assistant_steward_proposals`）；实现 `AssetRegistry` 与四大只读采集器（工作区与产物、Fleet 算力与端口、Usage/Budget 额度、自定义订阅）；强化敏感路径阻断矩阵。验收：`bun test server/tests/asset-hub.test.ts server/tests/http-hiring-assets-wiring.test.ts`。

## P2 Steward 巡检与受控整理提案

- [x] P2 `T-lares-steward-patrol`：实现 Steward 巡检 Routine 模板、异常规则引擎（磁盘/预算/到期/大体积冗余）、每日/每周简报落盘、整理提案接入 `Proactive` Hard-Stop 审批与 Attention Inbox。验收：`bun test server/tests/asset-hub.test.ts server/tests/http-hiring-assets-wiring.test.ts`。

## P3 桌面端 3 分钟首次启动引导与资料页升级

- [x] P3 `T-lares-asset-web-desktop`：在 `/assets` 升级四大资产总账分页与 Steward 提案面板；在桌面首次启动向导串联模型探测、opaque 目录授权与 3 人创始团队一键初始化。验收：`bun run --cwd apps/web test:unit tests/unit/asset-hub.test.tsx tests/unit/desktop-first-run.test.tsx tests/unit/quests-workbench.test.tsx`；`(cd desktop && CGO_ENABLED=0 go test -count=1 ./...)`；`node scripts/check-ui-selectors.mjs`。
