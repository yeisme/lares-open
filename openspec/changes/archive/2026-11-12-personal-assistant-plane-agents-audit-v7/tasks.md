## G. 合同、mock 与对接包
- [x] G.1 contracts：Run 归属字段、`herdr_core`、`todo_dispatch`、proposals / approvals / audit / tags 规范化，4 个能力键 fail-closed
- [x] G.2 bff-client：HTTP 与 mock（`MockAuditLedger`、标签校验、`?tag=`）；Run 审批线上值 `approved|denied`
- [x] G.3 单测 `agents-audit.test.ts`
- [x] G.4 根级 change、后端本地 change、`docs/handoff/backend-agents-audit-v1.prompt.md`

## C/D. 会话与审计
- [x] C.1 会话行只有 bot、team、agent，带调度者，树状层级，「你派的」分组
- [x] C.2 「会话 / 管理」切换，Bot 表筛选、排序、批量操作
- [x] C.3 右栏 6 个页签（概览 / Agent / 改动 / 成果 / 工作区 / 资料），1–6 键切换
- [x] D.1 `#/audit` 待决策 / 决策记录 / 审计日志；unknown 只能对账；CSV 本地导出
- [x] D.2 e2e `sessions`、`audit`，浅色和深色 axe

## E/F. 页内助手与待办
- [x] E.1 `AgentBubble`：拖动、吸附四角、偏好持久化；⌘J；`/bots` 页隐藏
- [x] F.1 待办分组、标签芯片、行内编辑
- [x] F.2 快速添加解析（单测）与标签管理（改名、合并、`?tag=`）
- [x] F.3 e2e `agent-bubble`、`todos`

## V. 验证
- [x] V.1 typecheck、vitest、build、全量 verify
- [x] V.2 截图走查
- [x] V.3 fake 后端在新端口下 fail-closed；28878 用新 dist 重启
