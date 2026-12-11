# 贡献指南

## 开始之前

- 读 [`AGENTS.md`](AGENTS.md) 的「核心不变量与禁止事项」——那些是硬约束，PR 会据此 review
- 读 [`docs/development-workflow.md`](docs/development-workflow.md) 了解分支、门禁、PR 与验收流程
- 大改动先开 issue 讨论，避免做完被打回

## 环境

```bash
bun install
bun run typecheck   # 类型 + UI 样式门禁
bun run lint        # oxlint + 样式/结构门禁
bun run test        # server + client + go
bun run build       # web dist + lares-node
bun run verify      # 全量验证并产出证据包
```

依赖：Bun 1.4+、Go 1.27+（`CGO_ENABLED=0`）、Node 26+（部分脚本）。

## 分支与提交

分支：`feature/<topic>`、`fix/<topic>`、`hotfix/<topic>`（从 `main`）、`release/<version>`。
基线一律从 `develop` 切出。

提交信息遵循 Conventional Commits，scope 建议带任务标识：

```text
feat(T-lares-routines-web): add routines page
fix(T-lares-fleet-stale-path): show gone state instead of silent 404
docs(T-lares-node-soak): record 10-minute sampling table
```

允许的前缀：`feat` `fix` `docs` `test` `chore` `refactor` `style` `perf` `wip`。

## 提交前必须

```bash
bun run typecheck && bun run lint && bun run test
```

CI 会跑同样的事。本地过了 CI 再挂通常意味着环境差异，先看 CI 日志。

## PR

- base 分支填 `develop`
- 标题用和 commit 一致的格式
- 描述里写清：改了什么、为什么、影响面、怎么验证、怎么回滚
- 涉及 UI 的附改前改后截图
- 涉及行为变更的附 `bun run verify` 产出的 `summary.json`

## 代码约定

- TypeScript 严格模式；不引入 `any` 兜底
- UI 不允许裸 CSS 选择器或硬编码 hex，走语义 token（`bun run lint` 会拦）
- 不引入重型编辑器/IDE 壳（见 `AGENTS.md` 不变量 2）
- 不主动跑 `go test -race`（见 `AGENTS.md` 不变量 1）
- 未知状态渲染为「未上报」，不要归零

## 报告问题

功能缺陷与建议用 issue 模板。安全漏洞请走 [SECURITY.md](SECURITY.md)，**不要开公开 issue**。
