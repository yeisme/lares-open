status: frozen
owner: agent/lares
updated: 2026-11-26
openspec: openspec/changes/lares-agent-team-ux-v1

# Lares 终端、五页 UI 与 E2E 收口

## 终端与原生 Chat

- **Native PTY** 由 lares-node 订阅和写入原始 PTY 字节，Hub WebSocket 转发给浏览器。终端大小以 cols × rows 下发，节点设置内核 PTY 窗口并触发 SIGWINCH。`TestRawPTYPassthroughAndRealSIGWINCH` 使用实际子进程做原始输入回显并接收 `WINCH:40 132`，本批 Go 复跑通过。构建与协议入口见 [Fleet 合同](../fleet/contract.md)。
- **xterm.js** 仅在 Fleet 的 PTY 透传视图懒加载。支持按键、搜寻、滚动历史和链接，初始化失败、能力协商返回 raster 或用户手动切换时可用栅格视图。字号修改后 FitAddon 重新计算尺寸，合并待发送的 resize，复用当前 PTY 会话。三种状态栏 Nerd Font 私用区字符映射为目录 `⌂`、分支 `⑂`、运行时 `⚡`，也处理 UTF-8 字节跨帧。
- **原生 Chat** 从允许读取的 Pi、Claude Code、Codex JSONL 会话日志消费结构化时间线，显示用户消息、助手 Markdown、思考折叠、工具卡与 Diff，支持发往当前线程。可在全部终端与 Chat 间切换，也可分屏同看，缺少结构化数据时明确提示。
- **Herdr A 方案** 保持当前执行器边界。Herdr 0.9.5 protocol 22 提供 pane 栅格快照、按键和文本输入，raw attach 返回 `mode: raster` 和 `resize_supported: false`，cols/rows resize 返回 `unsupported`。需要真实 raw/SIGWINCH 的线程由 lares-node Native PTY 承载。[真实 Herdr socket 验证](./herdr-raw-passthrough-2026-11-25.md)覆盖快照、文本回退和尺寸拒绝。

## 五页 UI

| 页面 | 图标与数据表达 |
| --- | --- |
| Commerce | 积分来源、预算门禁、通道和扣减计划使用语义图标。快速/闲时报价图取自 quote，显示积分与可用余额，缺值标为未上报。 |
| Media | 状态和成本读数使用语义图标。状态分布按任务计数，成本图按任务展示已扣积分，未知和对账继续显示状态。 |
| System | 能力开关用对应图标，连接器展示状态分布，MCP 展示各服务工具数以及风险分布。 |
| Guide | 曲面入口、功能说明与首跑步骤按动作配图标。指引链接进入现行页面和分区。 |
| Cockpit | 观察、介入和时间轴统一图标。成员分布和事件构成按实际投影计数，竞技场比较以明确标注的演示数据展示，缺失遥测写为未上报。 |

## 质量与复跑

全量趋势和本轮逐条证据见 [E2E 分诊记录](../quality-e2e-gaps.md)。初始 `9ebbca7` 为 624 条，564 passed、47 failed、13 skipped。`359551d` 为 624 条，605 passed、7 failed、12 skipped。

13 条历史 skipped 中，1 条是 `polish-v12-a` 在路由挂载前读按钮数量的就绪竞态，已改为等待舞台和可分配按钮，验证 Esc 关闭与焦点返回。其余 12 条是显式环境门禁，分别为 `PA_LIVE_INTRANET=1` 的内网和持久化验收 1 条，以及 `PA_LIVE=1` 的 Social WorkOS live 验收 11 条。

Session auth、Web Push 和 Workbench live BFF 通过 `apps/web/tests/e2e/live-backend.ts` 启动当前 checkout 的 Lares 服务。夹具使用回环随机端口、隔离临时状态目录、内存种子和模拟执行器。浏览器走真实 HTTP、SSE 和会话 Cookie，用例结束关闭服务并删除夹具状态。
