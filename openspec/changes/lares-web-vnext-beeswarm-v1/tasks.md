# 交付与验收

## R1–R5 已合入 Web vNext 基线

- [x] R1 — 落地蜂群简报、唤醒护栏、快照协商与增量 SSE（`4ecc39d`）。
- [x] R2 — 移除旧壳层和重型视觉依赖，启用目录树与固定双槽（`50c1f3d`）。
- [x] R3 — 交付能力台、1:1 Bot 工作区及编队指挥室（`26c5fac`）。
- [x] R4 — 重建运营页面、纯 SVG 遥测与 Fleet，并完成 live 错误态和交互打磨（`61842e9`、`ed24564`）。
- [x] R5 — 更新 19-spec E2E/Axe 矩阵、预览隔离、30-Bot 压测与 UI 债基线（`e97c107`）。

## R6 分项交付

以 `e97c107` 为集成起点，三路并行合流并完成全量门禁验证：

- [x] CLI — 发布 `swarm brief/view/post`，验证三种输出、重复唤醒与设备锁（`b62f3cd`）。
- [x] MCP — 发布简报资源、动作发现与执行，验证 owner 过滤、回执和护栏与 HTTP 一致（`b62f3cd`）。
- [x] Packs — 完成商业客户端和显式 mock、导入预览、按项计数、脱敏导出与下载（`b62f3cd`、`d6e1ff1`）。
- [x] Onboarding — 从能力台/系统页接入三步引导，验证真实 Local Hub 探测、应用回执与 live 错误态（`d6e1ff1`）。
- [x] Docs — 同步三组 delta 与 canonical spec、ADR 指针、使用指南、性能及发布手册（`a44eda6`）。
- [x] 集成 — 在汇合版本验证 CLI/MCP、商业 Web 与真实控制面闭环（全量 `bun run verify` + 141/141 OpenSpec）。

## 文档验收记录

| 命令 | 结果 |
| --- | --- |
| `openspec validate --all --strict --no-interactive` | `Totals: 141 passed, 0 failed (141 items)` |
| `node scripts/check-docs.mjs` | `docs index ok: 85 markdown files, 92 links` |

三组 delta 的 Requirement 与 Scenario 正文和各自的 canonical spec 逐字一致。
