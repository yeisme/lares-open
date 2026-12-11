## ADDED Requirements

### Requirement: 核心业务跨页面操作 SHALL 具备即时状态闭环联动

用户在单人公司主工作流中执行关键写操作后，关联页面与全局通知栏 MUST 立即感知并给出下一步直达动作：
1. 在 Hiring Studio 录用候选人后，SHALL 自动刷新 Bots 列表并提供一键「立即对话」按钮直达该新员工聊天会话；
2. 在「工作 -> 待你拍板」批准 Chief of Staff 计划草案后，SHALL 同步刷新「例行排班」数据并提示新建 Routine 数量；
3. 在「资料 -> 资产总览」执行只读同步或处理 Steward 整理提案后，SHALL 同步更新顶部固定通知栏的资产告警与待拍板计数。

#### Scenario: 录用新员工后一键直达对话
- **WHEN** 用户在 Hiring Studio 点击「正式录用」并成功返回
- **THEN** 界面 SHALL 刷新工作台 Bot 快照并展示「立即对话」按钮，点击后 SHALL 跳转到该新员工的会话页

### Requirement: 全站七大页面 SHALL 清零死胡同空态与样式红线

对 `Dispatch`、`Bots`、`Teams`、`Work (/quests & /routines)`、`Assets`、`Fleet`、`System` 七个核心页面进行统一 UX Review 与收口：所有空态 MUST 附带明确可执行主操作，所有英文内部状态枚举 MUST 映射为清晰中文，且全站 MUST 持续通过 `scripts/check-ui-selectors.mjs`（0 裸选择器、0 硬编码 hex 颜色）。

#### Scenario: 样式与可访问性门禁全绿
- **WHEN** 完成全页面打磨后执行 `node scripts/check-ui-selectors.mjs && bun run typecheck && bun run lint`
- **THEN** 所有门禁 SHALL 以 exit 0 通过且零裸选择器、零硬编码 hex 色值
