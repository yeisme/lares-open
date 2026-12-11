# Tasks: personal-assistant-bot-hub-v1

## 1. 合同与客户端包

- [x] 1.1 [PHASE: FRONTEND] [owner: packages/contracts] `ChatMessageItem`、Bot 会话字段、`features.bot_chat_history/bot_create`、`limits.max_bots/max_message_chars`；Verification：`bun run test:unit`。
- [x] 1.2 [PHASE: FRONTEND] [owner: 原 BFF 客户端] 会话读写、新建与编辑 Bot、`MockBotHub` 会话引擎；Verification：`tests/unit/bots.test.tsx`。
- [x] 1.3 [PHASE: FRONTEND] [owner: packages/client-core] `chat.*` / `bot.*` 事件触发会话重拉；Verification：`tests/unit/bots.test.tsx`。

## 2. Bots 界面

- [x] 2.1 [PHASE: FRONTEND] [owner: packages/ui-kit] Grok 式原语与 token；Verification：`bun run typecheck` 与 UI 门禁。
- [x] 2.2 [PHASE: FRONTEND] [owner: apps/web] `#/bots` 列表/会话/电脑三栏、首页重定向、AppShell full-bleed；Verification：e2e B1。
- [x] 2.3 [PHASE: FRONTEND] [owner: apps/web] 新建/编辑 Bot、群聊派发、电脑面板动作；Verification：unit、e2e B4。

## 3. 质量与联调

- [x] 3.1 [PHASE: FRONTEND] 四视口无溢出、浅色/深色 axe、reduced-motion；Verification：`bun run test:e2e`。
- [x] 3.2 [PHASE: INTEGRATION] 与 `agent/personal-assistant`（HERMES_MODE=fake）联调会话读取、发消息与回复、新建与改名；证据：`temp/integration-test-runs/2026-11-08T10-41-25Z-bot-hub-live/`（8/8 步通过，3 次写入均带幂等键，PATCH 带 If-Match）。
