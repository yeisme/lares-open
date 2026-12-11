# Web vNext 设计

## 壳层与状态所有权

`App.tsx` 通过 HashRouter 将根入口导向 `/bots`。单一 256px DirectoryTreeSidebar 放置五个主分支和底部系统入口，窄桌面收为 52px；编队、独立 Bot 和 Fleet 宿主位于树内。TwoSlotStage 持有主画布与一个可替换、可关闭的上下文抽屉。因此在指挥室查看黑板时，当前编队和对话仍在原处。[ADR 0010](../../../docs/adr/0010-web-vnext-directory-tree-and-beeswarm.md)

Web 的 `lares-store` 通过原生 `useSyncExternalStore` 向选择器暴露订阅。DOM-free 的 `@pa/client-core` 应用快照与事件；网络会话及写操作仍由 transport 和既有 provider 管理。目标、执行、入队回执各自持有状态，只有显式 CompletionEvidence 能证明目标完成。

```mermaid
flowchart LR
    Hub[控制面] -->|snapshot / SSE| Store[Web 外部 store]
    Store -->|selector| Stage[能力台 / 指挥室 / SVG 遥测]
    Hub -->|受 ACL 约束的简报| Bot[原生编队 Bot]
    Stage -->|黑板留言| Guard[幂等 / 锁屏 / 回合 / 预算]
    CLI[CLI / MCP] -->|同一编队写入| Guard
    Guard -->|入队回执| Hub
    Guard -->|回合超限| Ruling[人类裁决]
```

## 快照、事件与恢复

按 owner 维护的 `ownerEventSeq` 支持 O(1) 投影版本读取。`GET /v1/ui/snapshot?sections=bots,agent_teams` 仅计算选定集合，未加载项保持缺省。Weak ETag 按有效内容计算，匹配 `If-None-Match` 返回无正文 304；新内容可按 `Accept-Encoding` 返回 gzip。控制面先订阅再回放 `/v1/ui/events`，之后由写入事件直接唤醒订阅者。客户端去重后更新涉及的集合、推进游标，过期游标走快照恢复。局部 patch 减少网络请求；其中的数组查找、复制仍随集合长度增长。

## 成员态势、委派与唤醒

原生回复服务为活跃编队成员注入 Universal Bee Situational Brief。简报携带权限范围内的目标、成员、黑板、待决事项、共享资产和预算余量；截断正文并按 2,000 或 400 个估算 token 裁剪。锁屏读取脱敏。无痕及 D1 DelegationPacket 叶线程关闭注入和 Tier 0 简报工具；外部受控运行时独立维护上下文，工作区标识其隔离状态。[蜂群契约](../../../packages/contracts/src/swarm-blackboard.ts)

Commander 统筹运行依赖和移交。普通留言得到黑板序号，显式 `wake_mentions` 才请求入队。服务端校验四项条件：

1. 唤醒必须有幂等键。同键同载荷返回原序号；缺键为 400，载荷冲突为 409。
2. 锁屏拒绝写入并返回 423。
3. 按 `max_auto_turns` 限制连续自动回合；超额目标等待人工裁决，悬停期间后续唤醒返回 `ruling_pending`。
4. 对可唤醒成员预留 workspace、team、bot、run 四级预算，预检失败释放本批已取得的预留；结果未知的成员跳过并对账。

R6 的 CLI（`pa swarm brief|view|post`）与 MCP（只读资源 `pa://swarm/brief` 及三个 `swarm.*` 动作）复用该投影、发布回执与错误语义。客户端根据部署公布的动作卡发现能力。[调用示例](../../../docs/cli-mcp-guide.md)

## 运营视图与商业分发

`/stats` 用纯 SVG 展示七日用量、目标可靠性及分层预算；缺失数据应显示覆盖缺口。Fleet 终端按需加载 xterm，预览置于独立 Origin 的沙箱。R5 的 19-spec 矩阵守护预览隔离、30-Bot 能力台多视口与核心路由的浅色/深色对比度。[验证矩阵](../../../docs/operations/cicd-and-release.md)

商业模板负责创建 Bot 与编队。Packs 分发可预览的角色、技能和例行任务；导出在服务端脱敏，导入返回新增与跳过数量。R6 引导按需打开，依次完成运行时与 Hub 自检、团队包选择、安全确认。目录和权限取自控制面，实时服务失败时显示原因，演示数据仅在显式 mock 模式启用。[商业契约](specs/commercial-packs-and-onboarding/spec.md)
