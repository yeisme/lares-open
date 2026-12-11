status: draft
owner: agent/lares
updated: 2026-11-24
openspec: —

# UI Wave Commerce + Media v2

## 目标与范围

本波次统一 Commerce 与 Media 的首屏事实链，使用 shared shell 的 StatusBadge、CostStrip 和 ResultSummary。允许写入的生产路径是 apps/web/src/pages/commerce、apps/web/src/pages/media，并补充指定 focused 测试和 E2E。没有修改共享 UI 原语、路由或并行 WIP。

## 统一状态链

Commerce 的首屏链路为报价已生成 → entitlement/packs 待验证 → 服务端验证 → 余额刷新 → 可进入具体执行。verifyCommercePacks 未返回 verified: true 时显示原因并停在阻断态，页面不伪造 confirmed。余额、tokens、USD 和时长缺失时保持“未知”或“时长未知”，不替换成 0 或百分比。

Media 的首屏链路为输入就绪 → quote 确认 → 任务执行 → 结果摘要。compare_3 显示候选并支持 adopt。unknown 状态保留“未知，需对账”，只显示单步 reconcile，不暴露普通重试。外发预检在服务端事实尚未提供时保持 unknown，不能把页面状态写成 clean。

## 页面事实

| 页面 | 首屏主任务 | 可见事实 | 失败/未知处理 |
|---|---|---|---|
| Commerce | 核对套餐、报价和执行门禁 | tier、billing mode、available credits、fast/off-peak quote、packs 数量、CostStrip | entitlement/quote 读取失败显示 alert；packs 拒绝保留服务端 reason 并阻断 |
| Media | 提交任务并核对结果 | 类型、lane、revision、积分、候选、compare_3、结果摘要、外发预检 unknown | unknown 只能 reconcile；失败显示 blocked；候选采纳保持现有 action gate |

## 验收证据

Focused unit 命令：

    cd ~/workplace/yeisme-agent/agent/lares
    bun run --cwd apps/web test:unit -- tests/unit/commerce-v4.test.tsx tests/unit/media-jobs.test.tsx

本轮输出为 2 个 test files、9 passed。

Focused Wave D E2E 命令：

    cd ~/workplace/yeisme-agent/agent/lares/apps/web
    PA_E2E_PORT=4973 PA_E2E_ARTIFACTS_DIR=~/herdr-survey/lares-design/ui-wave-commerce-media-v2
      bunx playwright test tests/e2e/media.spec.ts --grep Commerce 与 Media Wave D --workers=1 --reporter=line

本轮输出为 5 passed。截图保存在 ~/herdr-survey/lares-design/ui-wave-commerce-media-v2/：

- commerce-light-1440.png
- commerce-dark-1440.png
- commerce-light-390.png
- media-light-390.png
- media-dark-1440.png
- media-dark-390.png

UI 门禁输出：check-ui-selectors.mjs 为 0 naked selectors, 0 hardcoded hex colors，check-primary-actions.mjs 为 301 TSX files。

## 证据边界

- 本轮 focused E2E 使用显式 ?mode=mock，证明页面状态、交互和可访问性结构，不证明真实 Provider、付费或部署状态。
- /v1/commerce/packs/verify 的真实服务端拒绝仍必须按 reason fail-closed。页面不把 mock 的 verified 结果写成生产确认。
- Media 外发预检当前明确显示 unknown，等待服务端事实。没有把未知写成 clean 或通过。
- 未运行全量 verify、全量 Playwright 或生产部署。

## 门禁备注

本轮 git diff --check、check-ui-selectors.mjs 和 check-primary-actions.mjs 通过。node scripts/check-docs.mjs 被仓库已有未登记文档阻塞，首个错误包含 docs/design/shared-shell-v2.md、docs/design/ui-wave-agents-cockpit-fleet-v2.md 和 docs/design/ui-wave-workbench-dispatch-v2.md，这些文件不在本轮允许写域内，未修改。

