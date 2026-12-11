## 改了什么

<!-- 一段话说明。多条用列表。 -->

## 为什么

<!-- 关联 issue / 用户反馈 / 设计文档。 -->

## 影响面

- [ ] 只改文档
- [ ] 改前端（附改前改后截图）
- [ ] 改后端 / 契约（说明兼容性）
- [ ] 改 `lares-node` / `desktop`（说明是否需重新分发二进制）
- [ ] 涉及数据库迁移

## 验证

- [ ] `bun run typecheck` 通过
- [ ] `bun run lint` 通过
- [ ] `bun run test` 通过
- [ ] 涉及 UI：真浏览器截图已附
- [ ] 涉及行为：`bun run verify` 的 `summary.json` 已附（`status: passed`）

## 回滚

<!-- 出问题时怎么退回去。 -->

## 检查清单

- [ ] 遵守 `AGENTS.md` 的核心不变量（无 `-race`、无重壳、无裸选择器/硬编码 hex）
- [ ] 没有提交 `.env`、密钥、构建产物、`temp/`
- [ ] 未知状态渲染为「未上报」，未归零
- [ ] 提交信息符合 Conventional Commits
