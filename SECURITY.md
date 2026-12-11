# 安全策略

## 报告漏洞

**请不要通过公开 issue 报告安全漏洞。**

请用 GitHub 的私密漏洞报告（Security → Report a vulnerability），或发邮件到仓库 owner 在 GitHub 主页公开的联系方式。

报告时请尽量包含：

- 受影响的版本或提交 sha
- 复现步骤
- 影响范围（能否远程触发、是否需要认证、影响哪些数据）
- 若已有 PoC，附最小复现

## 响应约定

- 3 个工作日内确认收到
- 评估后给出修复计划与时间窗
- 修复发布前不会公开细节；发布后会在 release notes 里致谢（除非你要求匿名）

## 支持范围

只对 `develop` 与最新 release 分支的当前代码提供安全修复。历史提交不单独回补。

## 部署方须知

Lares 默认按「单机自托管」设计，默认配置的安全边界：

- `lares-node` 零监听端口，只走 stdio
- 隧道目标默认仅限回环地址
- 敏感情境（`.ssh/`、`.env*`、`*.pem`、`*.key`）在节点侧默认阻断
- 生产模式（`NODE_ENV=production`）强制 `session` 或受信代理认证 + 持久化存储
- 未带 `?mode=mock` 时不会静默回退假数据（fail-closed）

**如果你把它暴露到公网**，请自行确认：反向代理 TLS、`PA_AUTH_MODE` 不是 `dev_owner`、`.env` 权限、以及 `LARES_ROUTINE_FIRE_REMOTE` 这类远程触发开关的限流策略。
