## ADDED Requirements

### Requirement: 移动端三端能力 SHALL 收敛至共享 `@pa/client-core` 与 `@pa/ui-kit` 原语

`@pa/mobile`、`apps/mobile-native`（`webDir: '../web/dist'`）与 `apps/web/src/components/mobile/` MUST 收敛至 `@pa/client-core`（`OfflineOutbox`、`MobileSyncCursor`）及 `@pa/ui-kit`（`MobileApprovalSheet`、`MobileHostBanner`、`MobileFleetReadOnlyCard`），保留兼容重导出，触控热区 `>= 44px` 且通过 `check-ui-selectors.mjs`。

#### Scenario: 离线指令入队与跨端重连按序冲刷
- **WHEN** 用户在离线状态下于移动端（PWA 或 Capacitor 壳）通过 `MobileApprovalSheet` 提交批准或追问，随后触发 `networkStatusChange(connected=true)` 或 `appStateChange(isActive=true)`
- **THEN** 共享 `OfflineOutbox` SHALL 以持久化不变的 `Idempotency-Key` 严格按 FIFO 顺序提交至 `POST /v1/mobile/commands`，且遇到任意失败响应即刻停止以保序等待下次恢复

#### Scenario: Capacitor 壳直接复用收敛后的 Web 构建产物
- **WHEN** 操作者基于 `apps/web` 执行静态构建并在 `apps/mobile-native/` 同步产物
- **THEN** `capacitor.config.ts` SHALL 直接指向 `../web/dist` 且关闭 `cleartext`，不产生重复移动端业务构建分支

### Requirement: 移动端唤醒、生物识别 `HTTP 423` 解锁、E2EE 配对与 `since_seq` 恢复 SHALL 遵循 Fail-Closed 协议

移动端接入 `APNs`/`FCM`、`Web Push` 与 `scanPairingQrAndPair` 时，MUST 校验 E2EE 票据 SHA-256 指纹并在 `HTTP 423` 时保持脱敏只读锁屏态直至生物识别解锁；恢复连接时 MUST 携 `since_seq` 调用事件流，遇 `cursor_expired` 全量重拉快照。

#### Scenario: HTTP 423 锁屏拦截触发原生生物识别解锁
- **WHEN** 移动端请求返回 `HTTP 423`（`device_locked`）且处于 Capacitor 原生环境
- **THEN** 客户端 SHALL 遮蔽敏感摘要并阻止批准按钮提交，调用 `unlockWithBiometrics()` 验证通过并完成 `POST /v1/auth/unlock` 后才可重新加载事件流与放行操作

#### Scenario: 二维码配对 SHA-256 指纹校验失败
- **WHEN** `scanPairingQrAndPair` 解析到的配对票据指纹与预期主机 SHA-256 指纹不一致或票据已过期
- **THEN** 配对状态机 SHALL Fail-Closed 保持在 `Unpaired` 状态，不写入 `PairedHostSession` 并触发错误触觉反馈

#### Scenario: PWA 推送点击唤醒至当前有效路径
- **WHEN** 用户点击 `Web Push` 系统通知或从主屏幕启动 PWA（`manifest.webmanifest` / `sw.js`）
- **THEN** 客户端 SHALL 导航至 `#/inbox`（或对应有效目标路径）并由 `since_seq` 游标对齐最新待办与审批状态，不跳转已退场的 `/workbench`

### Requirement: `FleetMobile` 机群视图 SHALL 严格保持只读且支持锁屏标题脱敏

`FleetMobile` / `MobileFleetReadOnlyCard` SHALL 仅展示只读机群概览（「只看，不操作」），MUST NOT 渲染终端写入、派发或迁移线程控件；`locked` 时 MUST 遮蔽线程标题与项目名，且对 `observability_disconnected` 线程仅保留 `unknown` 对账标识。

#### Scenario: 锁屏态下渲染只读机群列表
- **WHEN** `MobileFleetReadOnlyCard` 与 `fleetNeedsYouItems` 在 `locked=true` 且存在 `observability_disconnected` 线程时渲染
- **THEN** 线程标题 SHALL 脱敏显示为 `'线程（锁屏已隐藏）'`，界面仅保留「只看，不操作」只读摘要且不渲染任何写操作控件
