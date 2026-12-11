# lares-daily-loop-and-v4-workbench-v1：日常高频闭环完善、4+1 导航降噪美化与 Lares v4 多模态工作台接入

## Why

1. **双目录拆分状态需统一收口**：单仓 `agent/lares/` 已完成仓库合并与多模端口转发（`lares-workspace-ports-panes-v1`），但旧目录 `agent/personal-assistant/` 仍有模块化拆分与运行时加固（`http/server.ts`、`http/responses.ts`、`workbench-seed.ts`、`cli-actions.ts`、`demo-live.ts`、`stdio-rpc.ts`、`PluginHost` 状态序列化）尚未合入单仓 `server/`。
2. **日常高频闭环与控制面持久化存在断层**：`PluginHost` 状态尚未接入双模数据库（`PGlite`/`PostgreSQL`）持久化；管家（Steward）首次开箱缺少真模型就绪探针；主动推进草稿（`/v1/proactive/*`）与一键提炼技能（`/v1/playbooks/skillify`）尚未打通前端日常交互。
3. **Lares v4 多模态与剧组后端处于前端零接入状态**：后端 `server/src/{media,scenarios,commerce,panes}` 已实现生图三选一、双轨生视频对账、三大场景剧组（漫剧主角锚点门禁与单镜重抽、剧本节拍与 Diff）、自适应右栏 `pane-deck`、四维 `ambient_hud` 与积分预估报价，但前端 `apps/web` 尚未消费。
4. **前端导航回潮膨胀与壳层视觉过载**：主侧栏膨胀至 6 项（含未国际化硬编码项 `/agents`，且 `/tasks` 与 `/quests` 割裂），违反「今天 / Bots / 工作 / 资料 + 设置」4+1 收敛设计；顶栏堆叠十余个控件，会话输入框缺少上下文水位条，媒体消息缺少防布局跳动（CLS=0）骨架。

## What Changes

- **单仓无损对齐（T1）**：将 `http/server.ts`、`http/responses.ts`、`workbench-seed.ts`、`cli-actions.ts`、`demo-live.ts`、`runtime/stdio-rpc.ts` 及相关加固测试无损合入 `agent/lares/server/`，完整保留 `lares-node` 端口转发预览、`fleet` CLI/MCP 与 `HcHerdrCoreClient`。
- **控制面日常闭环加固（T2）**：补齐 `PluginHost` 双模数据库（`office-persistence.ts`）持久化与 `revision` 乐观锁恢复；扩展 `GET /v1/steward` 返回 `live_ready`、`last_verified_at`、`budget_remaining_tokens`；在 `GET /v1/capabilities` 完整暴露日常闭环与 v4 能力位；支持 `LARES_SEED_PRESET=live_demo` 可选开发演示种子。
- **共享契约与 BFF 客户端扩展（T3）**：在 `@pa/contracts`、原 BFF 客户端、`@pa/client-core` 新增主动草稿、Skillify、自适应 `PaneDeck`、四维 `AmbientHud`、多模态 `MediaJob`、场景剧组 `CrewSession` 与 `CommerceQuote` 类型/API/SSE 处理及 `?mode=mock` 确定性契约桩。
- **4+1 导航收敛与全局壳层降噪美化（T4）**：主侧栏严格收回「今天 / Bots / 工作 / 资料 + 底部设置」4+1 结构；将 `TasksPage` 6 视图融入统一「工作」中心并保持 `#/tasks`、`#/work`、`#/agents` 深链 100% 兼容；顶栏收敛为左面包屑/中状态提示/右三簇操作岛；统一 `PageBar`、11px `Badge`、单主按钮层级、紧凑密度档与中英双语词表。
- **日常高频闭环界面打通（T5）**：「今天」页整合管家真模型向导入口、主动草稿键盘分拣（`J/K/A/D`）与内联队列并发抽屉；`#/bots` 会话新增输入框底部上下文状态条、CLS=0 固定比例媒体骨架、回复记忆溯源就地审阅卡与成功 Run 一键 `Skillify` 弹窗。
- **Lares v4 多模态与自适应右栏接入（T6）**：在 `#/bots` 右栏挂载四维 `AmbientHud` 与 `AdaptivePaneDeck`（`bot_profile_compact`、`storyboard_cast` 主角锚点冻结门禁与单镜重抽、`script_outline_diff`、严格 `sandbox="allow-scripts"` 无 `allow-same-origin` 的 `live_webapp_sandbox`），接入同线程生图 `compare_3` 三选一、闲时半价报价确认与视频 `unknown` 单步对账。
- **跨端全量验证与脱敏证据归档（T7）**：完成服务端、客户端、Go 节点/桌面端（严禁 `-race`）测试及 1440/1024/390 明暗双主题 Playwright + Axe 零 serious/critical 验收，输出六文件脱敏证据包。

## Non-Goals

- 不引入 Monaco、CodeMirror、xterm、TipTap、Yjs、CopilotKit、TanStack、Redux、dnd-kit 或 `@oomol-lab/open-connector`。
- 不破坏 `lares-node` 零监听端口、`Goal` 显式完成证据门禁、`unknown` 仅对账不盲目重试、`null` 额度绝不渲染为 `0` 等核心不变量。
- 不运行任何 `-race` 检测；不发起未授权的外部付费调用、远程推送或生产部署。
