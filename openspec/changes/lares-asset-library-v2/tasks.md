# M1 CONTRACT 任务

## P0 C0 OpenSpec (CONTRACT)

- [x] P0 `T-lares-asset-v2-C0`：冻结提案、设计、任务和规格。验收：`openspec validate lares-asset-library-v2 --strict`。

## P0 C1 contracts (CONTRACT)

- [x] P0 `T-lares-asset-v2-C1`：实现三套字段 schema、集合与卡片纯函数、能力位、错误码和增量成果字段。验收：`bun test packages/contracts/tests/asset-library-v2.test.ts packages/contracts/tests/asset-uri.test.ts packages/contracts/tests/assets-hub.test.ts`。

## P0 C2 client-core (CONTRACT)

- [x] P0 `T-lares-asset-v2-C2`：实现圆角策略、视图度量、偏好清洗、列式索引、撤销 reducer 与颜色纯函数。验收：`bun test packages/client-core/tests`。

## P0 C3 bff-client (CONTRACT)

- [x] P0 `T-lares-asset-v2-C3`：接线新方法、refs 查询、asset_v2 Mock 场景和共享纯函数。验收：`bun test packages/api-client/tests packages/api-mocks/tests/asset-library-v2.test.ts`。

## P0 Final gates

- [x] `bun test packages/contracts/tests packages/client-core/tests packages/api-client/tests packages/api-mocks/tests`
- [x] `bun run --cwd apps/web test:unit tests/unit/workbench.test.tsx`
- [x] `bun run --cwd apps/web test:unit`
- [x] `git diff --check && bun run typecheck && bun run lint`

## P0 M3 CONTRACT

- [x] P0 T-lares-asset-v2-M3-C0: incremental board capability, endpoints, CAS/ETag, Drizzle table, minimap, cluster, free-board and lineage contracts.
- [x] P0 T-lares-asset-v2-M3-C1: @pa/contracts board schemas, parsers, If-Match helpers, error codes and independent capability flag.
- [x] P0 T-lares-asset-v2-M3-C2: @pa/client-core cluster layout, spatial hash snapping, region containment, star lineage edges and explicit board preferences.
- [x] P0 T-lares-asset-v2-M3-C3: @pa/api-client board HTTP/Mock CRUD, CAS, idempotency, lock-screen handling and capability isolation.
- [x] M3 BACKEND: implement board Drizzle persistence and server routes in the backend phase.
- [x] M3 FRONTEND: implement board canvas UI and minimap in the frontend phase.
- [x] M3 INTEGRATION: verify the real cross-side board flow in a separate integration phase.

## P0 M2 CONTRACT

- [x] `T-lares-asset-v2-M2-C0`：追加叠放、连续审阅、确定性拼音和 Steward 重复清理提案的 Requirements、Scenarios、任务与契约签名。验收：`openspec validate lares-asset-library-v2 --strict`。
- [x] `T-lares-asset-v2-M2-C1`：以增量方式扩充 `@pa/contracts` 的叠放字段、能力位、错误码、重复提案 schema、空间卡字段和零依赖拼音匹配器。新增 M2 单测，既有测试零改动。
- [x] `T-lares-asset-v2-M2-C2`：实现 `@pa/client-core` 叠放索引与显式偏好清洗，保持默认偏好键集合不变。新增 M2 单测，既有测试零改动。
- [x] `T-lares-asset-v2-M2-C3`：实现 `@pa/api-client` 重复清理提案传输、叠放原子 Mock 校验、M2 能力位和富种子。新增 M2 单测，既有测试零改动。
- [x] M2 final gates：按任务卡执行包级、M1 服务端、Web 聚焦、diff/typecheck/lint 命令，并将脱敏证据写入 `temp/integration-test-runs/m2-contract-20261129T102230Z/`。

## P1 M2 INTEGRATION

- [x] M2 INTEGRATION：真实控制面与 Chrome 跨端联调覆盖叠放唯一封面、原地展开拆叠、确定性拼音搜索、Steward 重复清理锁屏审批、成员变更保护和沉浸查看器，5/5 场景通过。证据：`temp/integration-test-runs/m2-integration-20261129T171929Z/summary.json`。

## P1 M1 INTEGRATION

- [x] M1 INTEGRATION：真实控制面与 Chrome 跨端联调覆盖批量口袋、部分冲突、锁屏、圆角策略、降级媒体偏好和诚实主色筛选，6/6 场景通过。证据：`temp/integration-test-runs/m1-integration-20261129T232700Z/summary.json`。
