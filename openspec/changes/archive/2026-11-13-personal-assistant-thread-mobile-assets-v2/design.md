# 设计说明

```mermaid
flowchart TB
  Empty["/tasks 空态: 没有符合条件的任务"] -->|有筛选条件| Clear["清空筛选 / 切回全部"]
  Empty -->|工作区为空| Preset["一键导入 Herdr 研发项目 / Demo 预设"]
  Drawer["ThreadDrawer"] --> Term["TerminalView (ResizeObserver + 历史 + 暂停滚屏 + 11键 + 退避重连)"]
  Drawer --> InlineDecide["内联 Needs You / Tier 2 审批条"]
  Drawer --> LinkOps["转为任务 / 存为资产 / 从 Herdr 生成项目"]
  Mobile["手机端 < 820px"] --> MCard["MobileFleetCard + 只读终端快照 + Push 深链"]
```

## 关键交互原则
1. **零强制干扰**：桌面终端保持轻量自研 ANSI 渲染，不引入重型 `xterm` 依赖；手机窄屏默认只读输出 + 大号触控审批条，显式点击才展开交互键盘。
2. **明确可访问性**：新增按钮、按键条、空态操作、移动端抽屉均遵循现有语义化 Token、≥ 44px 手机触控目标与 `axe-core` 无严重违规标准。
