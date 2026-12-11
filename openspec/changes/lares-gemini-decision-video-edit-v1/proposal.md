# Gemini Decision 1 多模态决策与视频裁片

## Why

剪辑者需要从长素材中找到可用的镜头，知道哪些去留判断仍有疑点，并能在推送时间线前亲自拍板。文档分类和 Bot 分诊也需要带概率的结构化判断，适合与剪辑共用模型接入、凭据和消费记账。

## What Changes

- Layer 1 在控制面提供 `gemini-decision-1` 多模态评估。Bot、CLI 和 MCP 可以就同一份视频、图像、文档或文本并行提问，查看判断、置信度及实际用量。[通用决策规格](../../specs/gemini-decision-core/spec.md)
- Layer 2 在 `vertical_media` 开启时提供视频决策剪辑。先在本地切分素材，再批量评分，仅对边界镜头精裁。剪辑者在三区裁片单复核待定镜头，将已确认的版本推送到 Editroom MCP 非破坏性时间线，或通过 headless 后端导出 MP4、FCPXML 1.11、CMX 3600 EDL。[视频裁片规格](../../specs/gemini-decision-video-edit/spec.md)

## Impact

单仓 owner 为 `agent/lares`。`@pa/contracts` 定义线上的字段与枚举，控制面拥有凭据、计划、裁决版本和执行回执，Web、CLI、MCP 消费同一投影。新增端点与命令沿用既有 owner 隔离、设备锁、预算和 Tier-2 审批。Web 使用独立的懒加载分包，保持现有工作台入口的体积预算。

需要停用视频剪辑时可关闭 `vertical_media`，通用评估仍可单独使用。回退前先核对在途执行并保留计划、幂等键和回执，供恢复后对账。本分支已有共享契约，运行时和端到端验收状态见[任务清单](tasks.md)。
