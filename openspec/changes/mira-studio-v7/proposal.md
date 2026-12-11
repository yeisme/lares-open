# Mira Studio v7：悬浮胶囊壳层与能力诚实多 Agent

## Why

ADR 0010 收口后的 Web 壳层把"去哪里"与"做什么"混在同一棵目录树里，工作区级工具没有固定入口；`/fleet` 把 Agent 会话呈现为原始滚屏；编排入口对所有运行时展示同一种 Swarm，掩盖了只有 `agy` 与 `kimi` 具备原生群集能力的事实；配额视图混入第三方网关与变现层；已鉴权的 Owner 本人却无法在自己的工作台读写 `.env*` 与 `~/.ssh/config`。Wave M0 已冻结增量契约（`mira-orchestration.ts`、`git-management.ts`、`ide-workbench.ts`、`richtext-and-media.ts`），本变更把这些契约落成可验收的壳层与工作台行为。[ADR 0011](../../../docs/adr/0011-mira-studio-v7-floating-capsule-and-capability-honest-agents.md)

## What Changes

- R1 悬浮胶囊壳层：32px 空拖拽条 + 顶部钉住的 40px 左/右胶囊；左胶囊承载 `5+1` 的 `nav-*` 与 Herdr/Bots 模式切换，右胶囊是 8 个工作区工具的唯一真源，零重复标签页。[壳层规格](specs/mira-floating-capsule-shell/spec.md)
- R2 Alma-Herdr 模式以转录、折叠步骤与 `1/2/3/Esc` 一键 CLI 提示呈现会话，真实终端仅在翻转后懒加载。
- R3 能力诚实编排：原生 Swarm 严格独占 `agy` 与 `kimi`，子代理树（深度 `<= 2`）为通用默认，`/btw` 一次性旁路提问对主上下文零写入。[编排规格](specs/capability-honest-multi-agent/spec.md)
- R4 纯 7-Agent 原生配额面板：恰好 7 行、零第三方网关、零付费墙、未知不归零。[配额规格](specs/richtext-media-and-native-quota/spec.md)
- R5 轻量 IDE、完整 Git + Worktree 生命周期、零 TipTap 双态富文本工作室与 6 类目媒体工作室四根支柱，全部零重型编辑器壳。[Git 与 IDE 规格](specs/git-worktree-and-lightweight-ide/spec.md) · [富文本与媒体规格](specs/richtext-media-and-native-quota/spec.md)
- R6 修订 Owner 文件访问：已鉴权 Owner 会话解锁 `.env*` 与 `~/.ssh/config`，配录屏遮罩与外发 DLP；`/etc/shadow`、`/proc` 与空字节注入继续硬封禁。

## Impact

单仓 owner 为 `agent/lares`。本变更对 [ADR 0010](../../../docs/adr/0010-web-vnext-directory-tree-and-beeswarm.md) 作出正式局部修订：桌面壳层由 256px 目录树演化为悬浮胶囊，`nav-*` 标识与顺序、Web 默认落点 `/ -> /bots`、`TwoSlotStage` 语义与 Clean-Slate 删减清单保持不变；归档时需同步 canonical 规格 `web-vnext-directory-tree-shell` 中 256px 条款。数据结构只消费 Wave M0 已冻结的版本化 schema，不新增数据库迁移，不修改既有字段语义。

回滚方面：壳层为纯前端变更，可在单次提交内恢复常驻目录树；Owner 文件解锁由单一开关控制；媒体"6 类目 + 其他溢出桶"仅为呈现层分组，契约枚举不变。规格校验以 `openspec validate --all --strict --no-interactive` 为准，E2E 以 `apps/web/tests/e2e/lares-ia.spec.ts` 的 ADR 0011 用例为准。
