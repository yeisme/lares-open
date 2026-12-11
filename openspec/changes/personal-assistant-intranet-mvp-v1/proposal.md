# Personal Assistant 内网正式 MVP

## 目标

将当前内存态 POC 控制面推进为可重启恢复、可后台巡检、默认连接真实 Hermes 的单用户内网 MVP。

## 范围

- PostgreSQL + Drizzle 持久化控制面状态；
- 反向代理身份头认证，开发环境保留显式 `dev_owner` 旁路；
- 内置 scheduler 与 unknown/reconcile 恢复；
- `/readyz`、capabilities 和运行脚本反映真实依赖状态；
- 保持 Goal、Run、Approval、ActionIntent、Bot、Team、事件游标及安全状态的既有合同。

## 非目标

不实现公开 SaaS、多租户、自建账号密码、Tier 3 自动写入、Hermes 私有数据库复制、未确认的 Gateway WebSocket takeover 或原生多端客户端。

## 兼容与回滚

Memory Store 继续用于单测和显式开发模式；Postgres Store 由 `PA_PERSISTENCE=postgres` 或 `DATABASE_URL` 启用。若迁移失败，正式启动失败而不是回退到内存。回滚通过关闭 scheduler、停止新版本服务并恢复上一版本代码完成，不删除数据库状态。
