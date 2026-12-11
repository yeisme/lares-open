## P. 流畅度
- [x] P.1 结构签名 / 实体签名分离，实时事件只局部替换实体（`data-rebuilds` / `data-patches` 计数）
- [x] P.2 阴影按需更新（66 / 250 / 500ms 节奏）、阴影图 1024、DPR ≤1.5、环境动画 10fps、离屏停渲染

## S. 会话可视化
- [x] S.1 contracts / bff-client：checkpoints、worktrees、triage、steer（mock 与 HTTP）
- [x] S.2 会话左栏分区、状态胶囊、悬停卡、置顶、处理 / 暂缓与撤销
- [x] S.3 时间线步骤折叠（新出现的默认展开）、检查点、密度、轮次小地图
- [x] S.4 右栏「步骤 / 改动 / 成果 / 终端」；恢复检查点需确认；steer
- [x] S.5 `sessions.spec.ts`；`composer` C3 按步骤组断言

## R. 资产引用
- [x] R.1 附件芯片、悬停预览、溢出收纳、上传状态
- [x] R.2 多选选择器（搜索、类型、最近使用、分组、预览、上传页）
- [x] R.3 拖入上传、消息附件网格与不可用占位；C5 浅 / 深色 axe 稳定

## T. 待办看板与白板
- [x] T.1 看板列 / 泳道 / 列内 `rank`；乐观更新与回滚；键盘「移到…」
- [x] T.2 拖到 Bot 派发（白板、看板、Bots 侧栏、会话头像）；团队落点 `team:<ref>`
- [x] T.2b 看板拖动时底部派发坞（Bot + 团队）；「移到…」菜单可派给团队；e2e K5b/K5c
- [x] T.3 白板泳道折叠与同格排序
- [x] T.4 `todo-kanban`、`todos`、`whiteboard`（含拖到 Bots 侧栏）e2e
