status: draft
owner: agent/lares
updated: 2026-11-27
openspec: none

# ADR 0007：agent 走 PR，不直推 develop

## 背景

Lares 同时有多个 agent 在同一个仓库工作，常见情形是多个 lane 共用一份工作树。实测出现过一次 `git add -A` 把另一条线的 61 个未提交文件带进提交的风险。直推 `develop` 时，这类问题进入共享分支后才被发现。

## 决策

`develop` 设为受保护分支，禁止直推。所有 agent 的改动通过 PR 合入，入口是 `scripts/agent-pr.sh`。每个 PR 附 `temp/integration-test-runs/<id>/summary.json`，且 `status: passed`。

## 理由

- **多 agent 并行**：每个 agent 在自己的分支上工作，彼此的未完成改动不会落在共享分支上，合并冲突在 PR 阶段暴露。
- **可实现审计**：每个改动有 PR 描述（改了什么、为什么、影响面、怎么验、怎么回滚）和绑定的证据文件，事后能追溯。
- **可回滚**：一个 PR 对应一个意图，回滚是一次 revert，不用从混合提交里剥离。
- **CI 卡口**：合入前必须过 [ADR 0006](./0006-ci-layering.md) 的各层；越界暂存、构建产物与凭据由 `.githooks/pre-commit` 在提交时拦截。
- **独立验收**：PR 是放置验收证据的位置，实现者之外的 agent 把 `bun run verify` 的 `summary.json` 附在这里。

## 后果

- 每次改动多一步分支与 PR，小改动也有固定开销；`scripts/agent-pr.sh` 把这些步骤收成一条命令来降低成本。
- 逃生口（`YEISME_GIT_HOOKS=0`、`SKIP_PREPUSH=1`）只跳过本地 hook，不能绕过分支保护与 CI。
