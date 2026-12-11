# Tasks

- [x] 1.1 [PHASE: BACKEND] `social.changed` 事件：经 socialHub 回调、在社交路由成功写后发出，refs-only
- [x] 1.2 [PHASE: BACKEND] 群模式 `auto`：候选 + `chooser` 接缝 + 规则选 0..4、`router_pick` 块、零选系统消息、@ 优先
- [x] 1.3 [PHASE: BACKEND] 额度预留/结算、`budget_blocked`、`GET /v1/social/spaces/:space_ref/budget`
- [x] 1.4 [PHASE: BACKEND] `PA_SOCIAL_LIVE_LLM=1` 响应器适配（默认关闭）
- [x] 1.5 [PHASE: BACKEND] `tests/social/realtime-router.test.ts`；`bun test` 与 `tsc --noEmit` 通过（不使用 race）
- [x] 1.6 [PHASE: INTEGRATION] 客户端用 `social.changed` 取代 8 秒轮询（片场在线时 60 秒兜底、群聊与空间列表按主题重拉；`client/personal-assistant/apps/web/tests/e2e/session-auth-live.spec.ts` 双上下文验证）
