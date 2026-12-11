# Tasks

- [x] 1. `GET /v1/steward/acceptance`（owner 范围、只读、days 1..30，默认 7）。
- [x] 2. 未批准外部写入统计（ActionIntent `approved_at`），覆盖起点前为 null，文档化未审计路径。
- [x] 3. Brief `delivered` / `delivered_at` / `channels`，`GET /v1/steward/briefs` 返回。
- [x] 4. ActionIntent `preview_before` / `preview_after`（仅调用方提供时）。
- [x] 5. 测试与 `openspec validate --strict`。
