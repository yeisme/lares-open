status: draft
owner: agent/lares
updated: 2026-11-19
openspec: —

# agentes-chat 借鉴记录

参考对象：<https://github.com/agentes-chat/agentes-chat>（2026-11-12 读取 README、`docs/adr`、`docs/design`）。

## 许可边界

agentes-chat 是 **AGPL-3.0-only**，名称与图标另受商标约束。本项目是**闭源商业软件**，混入任何 AGPL 代码都会迫使整个产品开源，所以这条边界没有例外：**只借鉴做法与决策**，不复制其源码、样式表、图标、音色参数或文案。需要对照时读它的 ADR 和设计文档，再按本仓库的结构与命名自己实现。

## 定位差异

| | agentes-chat | Personal Assistant |
| --- | --- | --- |
| 对象 | 团队 + Agent，自托管 Slack 替代 | 一个人的工作系统，Bot 是同事 |
| 主界面 | 频道、私信、线程 | 调度台、会话、片场、任务、资产 |
| 交付 | Docker Compose + Postgres，Web / Expo / Tauri | Bun 单进程 + PGlite/Postgres，Web/PWA + MyGo 桌面 |

## 已采用

| 做法（来源 ADR） | 本项目落点 | 状态 |
| --- | --- | --- |
| 共享逻辑不共享界面，客户端包禁止 DOM（0035） | `packages/client-core`、`packages/contracts` 守卫测试 | foundations-v13 |
| 明暗两套 token 作为单一来源，一个测试守住与 CSS 一致（0035、design refresh） | `packages/tokens` | foundations-v13 |
| 声音用代码合成，默认关闭（0070） | `packages/ui-kit/src/sfx` | foundations-v13 |
| 浏览器通知走 service worker，点开落到对应页面（0071） | `apps/web/public/sw.js`、`src/lib/notify.ts` | foundations-v13；VAPID 离线推送见 web-push-client-v1 |
| Agent 回答整条出现，输入框上方一行说谁在做什么（0010 修订） | 会话、群聊（工作行 + 整条淡入） | mobile-motion-v1 |
| 没被 @ 的消息由路由挑人，可以没人答（0013、0049） | 后端群组 `auto` 模式 | social-realtime-router-v3 |
| 每次模型调用前预留额度，逐 Bot 记账（0012） | 后端 `/v1/social/spaces/:ref/budget`；群聊编排里的「今日额度」行 | social-realtime-router-v3、session-realtime-v1 |
| 会话 token、扫码配对新设备（0006、0035） | 后端 `session` 认证模式；登录设备面板、配对二维码、`pa auth` 恢复命令 | session-auth-v1、session-realtime-v1 |
| 实时改订阅 SSE `social.changed`，只带引用，轮询只作断线兜底 | 片场、群聊、空间列表 | session-realtime-v1 |
| 手机端底部抽屉与底部标签栏 | `ui-kit` BottomSheet、Bots「电脑」检查器 | mobile-motion-v1 |
| 设计硬规则：卡片中性、状态只用带图标芯片、强调色只给 Agent 身份、琥珀只给等人处理、只做进入动画 | `docs/design-system.md` | foundations-v13 |

## 暂不采用

- 团队、频道、组织多租户：与个人工作系统定位不符。
- Expo 原生重写：一个人维护两套界面成本过高；手机端先用 PWA，需要上架时再包壳。
- Composio、邮箱、Postgres 连接器、Agent 专属电脑：等真实模型与审批链路稳定后再评估。
- 一键安装脚本与公开落地页：许可与是否公开仓库需要用户决定。
