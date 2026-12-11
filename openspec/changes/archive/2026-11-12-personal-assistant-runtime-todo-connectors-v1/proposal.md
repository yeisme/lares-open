## Why

根级 change `personal-assistant-runtime-todo-connectors-v1` 把运行时、斜杠命令、待办与连接器三块合同交给本控制面生产。客户端要在基地里原地发命令、管理待办和查看飞书等外部消息，需要控制面给出真实状态，而不是本地编造。

## What Changes

- `src/runtime/`：运行时注册表与 fake / hermes / codex / claude_code 四个驱动；Bot 对话按 `runtime_ref` 分发；线程命令路由。
- `src/todos.ts`、`src/todo-types.ts`、`src/todo-seed.ts`：待办服务、Run 状态回写、种子数据；快照 `todos[]`；持久化。
- `src/connectors.ts`：Hermes 网关只读探测、OpenClaw 安装探测、fake「飞书（模拟）」与入站待办同步。
- 测试 `tests/{runtime,todos,connectors}.test.ts`。

## Impact

- 全部新增；旧路由与字段不变。Hermes 运行时不接对话，fake 模式继续模拟回复、real 模式继续停在 queued。
