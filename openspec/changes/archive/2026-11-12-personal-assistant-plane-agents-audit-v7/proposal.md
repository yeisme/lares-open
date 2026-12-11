## Why

> 基地（3D / 2.5D）已在 `personal-assistant-dispatch-console-v1` 中由调度台取代，相关代码、测试与说明均已删除；本文只保留仍然有效的部分。

用户看了 v6 的结果，反馈了这些问题：
- 会话里出现终端和工作树，不合理；
- 缺少让人做方案决策的审计页；
- 顶栏里的悬浮助手不容易注意到；
- 待办列表不好看，也没有标签；
- 后端 agent 需要一份可以直接开工的对接包。

## What Changes

- **会话**：只有 Bot、群聊和 Agent 三类。Agent 行写明调度者。终端和工作树收进 Agent 的「工作区」页签。新增「会话 / 管理」切换，管理页是 Bot 表，支持筛选、排序和批量操作。右栏有 6 个页签，可用 1–6 键切换。
- **审计**：新页面 `#/audit`，包括待决策、决策记录、审计日志三块；新能力 fail-closed。
- **页内助手**：右下角助手球代替顶栏的 AgentDock，可拖到四个角，位置存进本机偏好。
- **待办**：列表按时间分组；支持标签芯片、快速添加解析和标签管理。
- **合同与 mock**：消费 `assistant.agents_audit.v1`（根 change `personal-assistant-agents-audit-v1`），后端对接提示词在 `docs/handoff/backend-agents-audit-v1.prompt.md`。

## Impact

- 新能力 `run_attribution`、`proposals`、`audit_log`、`todo_tags` 没有声明时，对应 UI 隐藏或只读。
- 新增本机偏好 `agentBubble`（非敏感 UI 偏好）。
