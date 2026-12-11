# Tasks

## 1. lares-node（Go）
- [x] 1.1 协议帧、hello、方法与事件
- [x] 1.2 herdr 执行层（快照、事件订阅、断线降级、终端镜像）
- [x] 1.3 遥测、runtime 探测、git 打包/应用、配额读数、drain、自升级
- [x] 1.4 Go 测试 + 对真实 herdr 只读 doctor

## 2. Hub fleet 模块
- [x] 2.1 存储与本机自动登记
- [x] 2.2 NodeLink（本机/SSH）、重连、状态机
- [x] 2.3 探测指纹、确认、安装、升级与强制更新
- [x] 2.4 线程投影、优先级、选机器、迁移
- [x] 2.5 路由、SSE、终端 WebSocket、审计
- [x] 2.6 MCP 工具
- [x] 2.7 bun 测试

## 3. 安全复审修复
- [x] 3.1 dev_owner 下 fleet 只对回环开放；写与终端升级校验 Origin；去掉 `ACAO *`
- [x] 3.2 运行时总开关 / 设备锁拦截派发、prompt、迁移；Bot 只能读 / 等 Bot 派发的线程；MCP 幂等冲突 409
- [x] 3.3 迁移目标位于父仓库内时新建独立仓库；node 拒绝不存在的 cwd
- [x] 3.4 删除机器清理 known_hosts；fleet 目录启动时收紧 0700
- [x] 3.5 后续：WebSocket 短期票据替代 `access_token`（`POST .../ticket`，30 秒、一次性、绑定 owner 与线程；session 与非生产 dev_owner 认票据）、自动更新固定摘要（`.sha256` 旁注 + 每版本首次钉住，`checksum_mismatch` / `digest_changed` / `digest_unpinned`）、幂等记录 TTL（默认 24 小时，按 100 次写入清理）、远端只留当前与上一个二进制；`tests/fleet-hardening.test.ts`

## 4. 联调
- [x] 4.1 本机 + SSH 机器：加机器、派发、终端、迁移、强制更新
- [x] 4.2 native 执行层经 Hub：派发、读屏、终端 WebSocket、追问、停止、Hub 退出无残留

证据：`temp/integration-test-runs/fleet-20261113-144327/`（派发→pi 回复 OK、终端 WS 读写与 401、带未提交改动迁移、drain_timeout→强制更新）；`07-security-gates.txt`（局域网 dev_owner 403、恶意 Origin 写与终端 403、无 ACAO）；`08-native-executor.txt`（native 经 Hub：派发、追问、终端、停止、退出无残留）；`09-terminal-ticket.txt`（只凭票据连上终端，重放与伪造票据 401）。
