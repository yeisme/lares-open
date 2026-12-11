# 设计：Social WorkOS v2 客户端

详细界面规格见 `docs/design/social-workos-v2-ui-spec.md`，本文只记录实现层决策。

## 分层

| 层 | 责任 |
| --- | --- |
| `@pa/contracts`（消费） | Zod 解析器；`parseXxx` 失败闭合，返回安全默认值与 `issues` |
| `@pa/client-core` | 纯状态机：舞台座位推导、群编排状态、租约、画布 hunk 状态机；块级 Myers/LCS diff；SSE 游标重同步 |
| `@pa/api-client` | `/v1/social|market|canvas|missions|leases|rhythm|taste|playbooks` 请求封装；`If-Match`、`Idempotency-Key` 由此注入 |
| `@pa/ui-kit` | `GenUiRenderer`、`LiveStage`（语义 SVG）、`SpaceSwitcher`、`RitualChip`、`DecisionCard` 等 |
| `apps/web` | 路由与页面装配；Zustand 只存 UI 偏好与当前空间引用 |

## 关键决策

1. **舞台用语义 SVG + CSS/WAAPI，不用 three.js。** 三维只在基因工坊的转台中用，`import('three')` 动态加载，关闭面板 dispose。理由：首屏体积与无障碍；SVG 节点可聚焦。
2. **GenUI 用自有白名单渲染器。** 不引入 CopilotKit。未知类型 → 折叠安全卡。所有文本走文本节点。
3. **diff 在 client-core 里做块级纯函数。** 不引入 Monaco / TipTap / Yjs。后端产生权威 hunk，客户端 diff 只用于预览与修订滚动条。
4. **空间切换即重订阅。** 切换时丢弃旧空间内存状态，新 `space_ref` 重新取快照并建立 SSE；多空间互不混用缓存键（键含 `space_ref`）。
5. **预算与金额用三态。** `known(n)` / `pending` / `unknown`；`unknown` 永不渲染为 0。
6. **乐观锁。** 基因 PATCH 与 hunk 决策带 `If-Match`；409 重新拉取，不静默合并、不自动重试。
7. **安装幂等。** `install` 的 `Idempotency-Key` 在抽屉打开时生成并在重复点击时复用。
8. **例外统一。** `locked` → `redacted_preview`；`unknown` / `reconcile_required` → 只显示"对账"；控制面不可达 → 阻断，不回退 mock。

## 舞台座位推导

```text
stage 接口 → seats[{bot_ref, zone, activity, bubble?}]
未知 activity 或未知 zone → reconcile_bay
locked → bubble = redacted
```

## 群编排状态（客户端视图）

```text
idle → lead_split → members_answering → lead_close → idle
members_answering --自动轮数达到上限或分歧--> suspended_for_ruling
suspended_for_ruling --人工裁决--> lead_close
任何状态 --人发言--> 轮数清零
```

客户端只显示 orchestration 接口返回的状态，不自行推进；不会产生第 5 个后台轮次。

## 测试策略

- 单元：解析器失败闭合；块级 diff；座位推导；三态金额；租约到期；`#/apps` 重定向。
- 组件/MSW：409 / 400 / 423 路径。
- e2e（Playwright，`?mode=mock`）：见 tasks。
- 样式：`check-ui-selectors.mjs` 为 0；axe 1440/1280/1024/390 明暗零 serious/critical；不使用 `-race`。
