status: draft
owner: agent/lares
updated: 2026-11-27
openspec: none

# Lares 开发工作流（新 agent 上手入口）

本文是新 agent 进入 Lares 仓库的唯一入口：怎么开分支、怎么提交、本地与 CI 各跑什么、怎么提 PR、怎么独立验收，以及已经实测踩过的坑。仓库级硬约束仍以 [AGENTS.md](../AGENTS.md) 为准。

> 待确认：`.githooks/`、`scripts/install-git-hooks.sh`、`scripts/worktree-doctor.sh`、`scripts/classify-failure.mjs` 与 `.github/workflows/` 由另一条线落地。本文按已商定的行为描述它们；落地后以实际文件为准，不一致时改本文。

## 1. 分支与 worktree

| 分支 | 用途 | 起点 | 合入 |
| --- | --- | --- | --- |
| `main` | 稳定集成分支，只接收 release / hotfix | - | PR |
| `develop` | 默认共享集成分支，受保护，禁止直推 | - | PR |
| `feature/<topic>` | 常规功能 | `origin/develop` | PR 到 `develop` |
| `fix/<topic>` | Bug 修复 | `origin/develop` | PR 到 `develop` |
| `hotfix/<topic>` | 线上紧急修复 | `origin/main` | PR 到 `main`，再回合 `develop` |
| `release/<version>` | 发版稳定 | `develop` | PR 到 `main` |
| `wt/<topic>`、`tmp/<topic>` | 临时 worktree 分支，随 lane 收口删除 | 按需 | 不直接合入 |

工作区放置规则引用 `yeisme-git-worktree-flow`（`.claude/skills/yeisme-git-worktree-flow/SKILL.md`）：

| lane | 默认工作区 | 理由 |
| --- | --- | --- |
| 需要实时预览、浏览器检查、截图迭代的 Web UI | 当前工作区、当前分支 | 预览进程和未提交的视觉改动要立刻可见 |
| 后端 API、服务、worker、迁移、长跑热重载 | 独立 `feature/<topic>` 分支 + 独立 worktree | 端口、数据库、日志不能干扰 UI 预览 |
| API 契约、schema、typed client、mock、共享 fixture | 契约 owner 指定的工作区 | 共享边界只能有一个写者 |
| 评审、调查、只做验证 | 不开写 worktree | 只读工作不应占用写租约 |

开独立 worktree 不等于隔离运行时：端口、数据目录、缓存、临时目录都要分开。临时分支和 worktree 在 lane 收口时删除，清理前先看 `scripts/worktree-doctor.sh` 的报告。

## 2. 提交信息

Conventional Commits，scope 带任务标识：`<type>(T-lares-<task>): <摘要>`。type 取 `feat` / `fix` / `docs` / `style` / `refactor` / `test` / `chore`。

```text
正例
fix(T-lares-fleet-stale-path): probe thread cwd via fs/roots and show a clear gone state
feat(T-lares-agent-pr): add agent PR helper script
docs(T-lares-workflow): add development workflow, ADRs and hook invariant

反例
fix: bug                          缺任务标识，无法回溯到哪个任务
update stuff                      没有 type，没有 scope
fix(T-lares-x): 修了很多东西 + 顺手重构 + 升级依赖   一个提交多个意图，不可单独回滚
```

一个提交一个意图。提交前 `git status --short`，只 `git add` 自己的路径，不用 `git add -A` / `git add .`。

## 3. 门禁速查

| 层 | 本地命令 | CI | 超时（设计目标） | 失败怎么办 |
| --- | --- | --- | --- | --- |
| fast | `bun run typecheck`、`bun run lint`、`node scripts/check-docs.mjs` | 每个 PR | 10 分钟 | 直接修，几乎无偶发 |
| test | `bun run test`（拆开跑：`test:server`、`test:client`、`test:go`） | 每个 PR | 25 分钟 | 先单跑失败文件，见第 7 节「负载假失败」 |
| e2e | `bun run test:e2e`（Playwright，单用例 30s、expect 20s） | 每个 PR 或夜间 | 40 分钟 | 单跑该 spec；看 trace 再判断 |
| build | `bun run build` | 每个 PR | 20 分钟 | 高负载下卡住见「build 卡死」 |

超时一栏是设计目标，实际值以 `.github/workflows/ci.yml` 为准（待确认）。分层理由见 [ADR 0006](./adr/0006-ci-layering.md)。

前端额外三项：`cd apps/web && bunx tsc -p tsconfig.json --noEmit | grep -c "error TS"` 必须为 0；`node apps/web/scripts/check-ui-selectors.mjs` 必须通过；单测统计用 JSON 输出，不用 grep 加 head。

## 4. PR 流程

agent 不直推 `develop`，一律走 PR（理由见 [ADR 0007](./adr/0007-agent-pr-flow.md)）。

```bash
scripts/agent-pr.sh --task T-lares-xxx --base develop --title "fix(T-lares-xxx): ..." --body-file /tmp/pr.md
```

脚本依次：拒绝在 `develop` / `main` 上运行；要求工作树干净；跑 fast 门禁；`git push -u origin HEAD`；`gh pr create`；按分支前缀（`feature/*`→`feat`、`fix/*`→`fix`、`docs/*`→`docs`）打 label；输出 PR URL。

PR 正文必须包含五项：

1. 改了什么
2. 为什么改
3. 影响面
4. 怎么验（命令与结果）
5. 怎么回滚

每个 PR 附 `temp/integration-test-runs/<id>/summary.json`，且 `status: passed`。

## 5. 独立验收

硬规则：实现者不能自己验自己。

```bash
herdr-task.py add --id T-x-verify --verify-of T-x-impl
```

把验收派给另一个 agent。验证 agent 在干净的 checkout 上跑 `bun run verify`，把生成的 `summary.json` 附到 PR。验证 agent 不修实现；发现问题就把失败证据回给实现者。

## 6. 逃生口

| 开关 | 作用 | 什么时候用 |
| --- | --- | --- |
| `YEISME_GIT_HOOKS=0` | 本条命令跳过 `.githooks/` 全部 hook | 仅限 hook 自身有 bug、或在脚本里做机械批量提交；用完不要写进 shell 配置 |
| `SKIP_PREPUSH=1` | 跳过 pre-push 的本地门禁 | 门禁已在别处跑过（例如刚跑完 `bun run verify`），或高负载下 pre-push 被误杀；CI 仍会兜底 |

两者都不能绕过 CI 和分支保护。用了就在 PR 里写明原因。

## 7. 已知坑（均为实测踩过）

- **负载假失败**：s101 的 load 常在 20-90 之间波动，全量并行时偶发失败。先单跑失败的那个文件：单跑通过就是假失败，单跑也挂才是真回归。`scripts/classify-failure.mjs` 会自动判。依据见 [ADR 0008](./adr/0008-failure-classification.md)。
- **build 卡死**：load 高时 vite 会在 `transforming...` 阶段停很久（实测超过 6 分 52 秒），前台等待会被工具 timeout 杀掉。用 `nohup` 放后台，再轮询日志。
- **多 agent 共用工作树**：routines 那一批有 61 个未提交文件，一次 `git add -A` 就会把别人的改动带进来。只 add 自己的路径；pre-commit 通过 `LARES_WRITE_SCOPE` 拦截越界暂存。
- **新页面是 lazy chunk**：routines 这类动态导入的页面，主入口 `index-*.js` 的 hash 不会变。验「是否上线」要看对应 lazy chunk 有没有生成，不要看主入口 hash。
- **dist 被清空导致 preview 瞬时 500 是正常的**：build 会先清空输出目录，期间 preview 返回 500，build 完成后恢复，不用处理。
