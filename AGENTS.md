# Lares (`agent/lares`)

`agent/lares` 是 Lares 控制面、多机节点 `lares-node` 与全平台体验消费端的统一单仓 owner（合并原 `agent/personal-assistant` 与 `client/personal-assistant`）。

## 仓内模块边界

- `server/`：唯一控制面与执行宿主（Bun + TypeScript + Drizzle ORM，支持 `PGlite` / `PostgreSQL`），拥有 Bot、Goal、ProductRun、Approval、Memory、PromptApp、Fleet Hub、远程文件/端口转发代理与 MCP/CLI（`lares` / `pa`）。
- `node/`：Go `lares-node` 静态二进制（`CGO_ENABLED=0`，`lares.node.v1` stdio NDJSON，零监听端口），负责 herdr/native PTY 执行、遥测、git、配额、安全只读文件、监听端口发现与流控隧道复用。
- `packages/`：共享只读契约与核心包（`@pa/contracts`、`@pa/client-core`、`@pa/api-client` / `@pa/api-mocks`、`@pa/ui-kit`、`@pa/tokens`、`@pa/dsh-plugin`）。
- `apps/`：Web 工作台（`apps/web`，React 19 + Vite + Tailwind v4）与移动端伴侣（`apps/mobile`）。
- `desktop/`：MyGo v0.6.3 原生桌面宿主（`CGO_ENABLED=0`），承载本地 PGlite 守护进程、胶囊、全局热键、文件桥与 `127.0.0.1` 本机端口转发绑定。

## 核心不变量与禁止事项

1. **禁止运行 `-race` 检测**：任何阶段不得主动运行 `go test -race` 或等价 race 检测。
2. **禁止重型编辑器/IDE 壳**：不引入 Monaco、CodeMirror、xterm、TipTap、Yjs、CopilotKit、TanStack、Redux、dnd-kit；代码/Diff 保持只读审阅与一键拉起本地 VS Code/Cursor。（经主人批准的例外：仅限 `apps/web/src/pages/fleet/` 终端透传视图按需懒加载 `@xterm/xterm` 及其官方终端 addon（`addon-fit` / `addon-search` / `addon-web-links`）实现原始 PTY 透传与交互，不得扩展至编辑器或其他重型壳，且必须保留栅格逃生口。）
3. **`lares-node` 零监听端口**：节点只经 stdio 通信；隧道目标默认仅限回环地址。
4. **预览 Origin 隔离与 Owner 文件访问**：Web 预览转发不得暴露 Hub 主站 `pa_session` Cookie 或 `localStorage`；已鉴权 Owner 本人会话允许直接读写工作区 `.env*` 与 `~/.ssh/config`（前端提供一键「录屏遮罩」），仅拦截内核系统路径（`/etc/shadow`、`/proc`、空字节注入）并在外部公开分享与集成测试证据导出时强制执行 DLP 脱敏。
5. **UI 样式门禁**：Web 不允许裸 CSS 选择器或硬编码 hex 颜色，必须通过 `scripts/check-ui-selectors.mjs`。
6. **Fail-Closed 与未知不归零**：未带 `?mode=mock` 不得静默回退假数据；`Goal` 完成必须有显式 `CompletionEvidence`；状态未知只能对账，不得盲目重试。
7. **集成证据**：验收证据写入 `temp/integration-test-runs/<run-id>/`（含 `summary.json`、`command.txt`、`stdout.log`、`stderr.log`、`env.json`、`artifacts/`），并自动脱敏。
8. **提交必须过门禁**：`develop` 受保护，禁止直推；每个 PR 必须附 `temp/integration-test-runs/<id>/summary.json` 且 `status: passed`；越界暂存、构建产物、凭据由 `.githooks/pre-commit` 拦截（`LARES_WRITE_SCOPE` 声明写域）。

## Active runtime skills

<!-- runtime-skills:start -->
- `agent-pipeline-development-constraints`
- `agent-platform-prd`
- `ai-native-cli-output-contract`
- `better-ui`
- `delivery-phase-contract`
- `owner-remote-cli`
- `personal-assistant-team-operator`
- `plan-ceo-review`
- `plan-eng-review`
- `ponytail`
- `project-integration-test-evidence`
- `ui-spec-frontend-workflow`
- `web-design-guidelines`
- `yeisme-coding-execution-driver`
- `yeisme-evolutionary-change-policy`
- `yeisme-frontend-design-router`
- `yeisme-frontend-quality-workflow`
- `yeisme-git-worktree-flow`
- `yeisme-mcp-router`
- `yeisme-ui-motion-quality`
<!-- runtime-skills:end -->

## 常用命令

```bash
bun install
bun run typecheck
bun run lint
bun run test
bun run build
bun run verify
```
