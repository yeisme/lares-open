# Lares Web vNext 与混合蜂群

## Why

用户进入工作台后，需要找到能承担任务的 Bot，知道同一编队正在做什么，并能及时处理需要人类决定的事项。旧版分屏、独立会话侧栏和 3D 场景让这三个动作分散在多个入口。[ADR 0010](../../../docs/adr/0010-web-vnext-directory-tree-and-beeswarm.md) 将 Web 首屏移到能力台，并保留收件箱的导航优先级。

## What Changes

- R1 提供工作区态势简报、可控的黑板唤醒及增量同步。Hybrid Bee-Swarm 让普通成员获得有界的只读事实，由 Commander 统筹派发、预算与人工裁决。
- R2–R4 用目录树、固定双槽、Bot 能力台和编队指挥室承载协作与运营。相较 `2142dfd`，`e97c107` 的 `apps/web/src` 从 136,850 行降至 37,054 行（减少 72.9%）。该轮构建记录的入口 JS 为 25.4 KiB gzip。[性能口径](../../../docs/DEPLOY_AND_PERF.md)
- R5 用预览隔离和能力台压力场景替代旧壳 E2E，并收紧 UI 债门禁。R6 将同一蜂群读写能力交付给 CLI/MCP，并把已有 Packs 与 Onboarding API 串成开箱、自检、导入和导出流程。[分波次验收](tasks.md)

## Impact

单仓 owner 为 `agent/lares`。Web 与自动化客户端消费公开投影，服务端保有权威状态和预算仲裁权。新增参数保持可选，省略唤醒标记时沿用被动留言，省略快照切片参数时沿用完整响应。桌面胶囊仍直达收件箱。发生唤醒异常时可关闭调用侧的显式唤醒，继续读写被动黑板；商业 UI 可独立回退，已有配置包格式不变。

正式规格覆盖[蜂群简报](../../specs/swarm-situational-brief/spec.md)、[目录树壳层](../../specs/web-vnext-directory-tree-shell/spec.md)与[商业分发及引导](../../specs/commercial-packs-and-onboarding/spec.md)。
