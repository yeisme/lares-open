# 设计说明

```mermaid
flowchart LR
  Web["Web / Mobile Client"] -->|POST /ticket + WS| Hub["ControlPlane + FleetHub"]
  Web -->|POST /v1/presets/apply| Hub
  Web -->|POST /v1/fleet/threads/:ref/to-todo| Hub
  Web -->|POST /v1/fleet/threads/:ref/capture-artifact| Hub
  Hub -->|stdio NDJSON: terminal.attach / terminal.resize / agents.read| Node["lares-node (Go)"]
  Node -->|herdr socket / native PTY TIOCSWINSZ| Exec["herdr / PTY"]
  Hub -->|persist| DB["PGlite / PostgreSQL"]
```

## 关键设计约束
1. **向后兼容**：`terminal.attach` 未传 `history_lines` 时默认回放 `120` 行并在 `attach` 响应返回 `history` 字段，不影响既有 `terminal.frame` 序号序列；`herdr` 不支持 `pane.resize` 时 `lares-node` 返回 `unsupported`，Hub 对非关键 resize 失败静默降级不中断流。
2. **安全边界**：`capture-artifact` 对终端文本执行密钥脱敏并强制 `sensitivity: "private"`；`PATCH /v1/artifacts/:ref` 受 `If-Match` 与 `device_locked -> 423` 保护；终端输入审计仅记长度。
3. **幂等预设导入**：`POST /v1/presets/apply` 要求 `Idempotency-Key`，仅补充尚未存在的 `project_ref` / `todo_ref` / `artifact_ref`，绝不覆盖用户已修改条目。
