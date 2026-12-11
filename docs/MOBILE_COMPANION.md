status: draft
owner: agent/lares
updated: 2026-12-01
openspec: —

# Lares 手机伴侣架构与操作手册（PWA 2.0 + E2EE + Capacitor 原生壳）

本文说明如何将手机长期连接到运行在电脑上的 Lares Hub，在「零 UI 重写」前提下同时支持 **PWA 2.0 安装体验** 与 **Capacitor iOS / Android 原生壳打包**，覆盖 E2EE 扫码配对（局域网直连 ↔ 公网中继）、`since_seq` 断网续传、离线指令发件箱与原生能力桥接。

---

## 1. 总体架构（零 UI 重写）

Lares 移动端复用 `apps/web/dist` 纯静态 SPA 产物，由四层协作完成手机长期随身指挥：

| 分层 | 仓内路径 | 职责 |
| --- | --- | --- |
| 长连控制面协议 | `server/src/mobile/` | 单调游标事件环（`since_seq` / `Last-Event-ID`）、中断优先推送订阅、配对票据签发、多机状态与 `Idempotency-Key` 幂等指令接收 |
| E2EE 配对与加密 | `apps/mobile/src/e2ee-pairing.ts` | 纯 WebCrypto X25519 + HKDF-SHA256 + AES-256-GCM、SHA-256 指纹校验、防重放滑窗（`REPLAY_WINDOW_SIZE = 64`）、`lan_direct` ↔ `e2ee_relay` 自动切换与多机切换 |
| PWA 2.0 指挥台 | `apps/web/public/manifest.webmanifest`、`apps/web/public/sw.js`、`apps/web/src/components/mobile/` | 独立安装、`share_target` 系统分享直达、离线指令发件箱、`MobileHostBanner`、`MobileApprovalSheet` 与底部 5 项拇指导航 Dock |
| Capacitor 原生壳 | `apps/mobile-native/` | 指向 `../web/dist` 的零重写 iOS/Android 壳；通过 `src/native-bridge.ts` 接入 FaceID/TouchID 423 解锁、APNs/FCM、前后台唤醒续传、Haptics 与原生扫码 |

> 设计原则：**Fail-Closed 与未知不归零**。所有远端访问强制 HTTPS（仅回环调试允许 `http://127.0.0.1`）；锁屏 423 状态下私有读取与操作默认阻断；网络抖动期间不盲目重复执行非幂等指令。

---

## 2. PWA 2.0 安装与系统分享接入

### 2.1 安装到主屏幕

- **iOS（Safari）**：打开 Lares HTTPS 入口 → 点击底部分享按钮 → 选择「添加到主屏幕」。应用以 `display: "standalone"` 全屏启动，底部导航自动适配 `env(safe-area-inset-bottom)`。
- **Android（Chrome / Edge）**：打开 Lares HTTPS 入口 → 点击地址栏「安装应用」或菜单「添加到主屏幕」。安装后长按桌面图标可使用 4 个快捷入口（`shortcuts`）：**工作台**、**对话**、**分发**、**素材库**。

### 2.2 系统分享接入（`share_target`）

`apps/web/public/manifest.webmanifest` 声明了 `share_target`，允许用户在手机相册、浏览器或其他 App 中点击「分享 → Lares」，将图片或文本/链接直接送入 Lares 素材库或对话输入栏，无需手动复制粘贴。

### 2.3 Service Worker 缓存与推送策略（`apps/web/public/sw.js`）

- **哈希静态资源（`/assets/*`）**：`Cache-First`，弱网或切后台恢复时秒开壳页面。
- **实时 API 与流（`/v1/*`、`/ws/*`）**：严格 `Network-Only`，绝不缓存业务状态，避免陈旧状态误导审批。
- **离线壳回退**：断网时回退至已缓存 SPA 壳并显示顶部重连状态，待发指令自动进入离线发件箱。
- **Web Push 通知**：监听 `push` 事件展示中断优先通知（Tier 2 审批 / Plan 完工 / Agent 阻塞），点击通知触发 `notificationclick` 直达对应路由。

---

## 3. E2EE 扫码配对与双传输（局域网直连 ↔ 公网中继）

### 3.1 配对流程

1. 电脑端通过 `POST /v1/mobile/pairing/ticket` 签发一次性 `assistant.pairing_ticket.v1` 配对票据（包含 `ticket_id`、`pairing_code`、`public_key_x25519`、`fingerprint_sha256`、`lan_endpoints`、`relay_url` 与 `expires_at`），并渲染为二维码。
2. 手机端扫码（Capacitor 原生壳调用 `scanPairingQrAndPair`，PWA 浏览器使用扫码或配对链接 `lares://pair?...` / `https://...?pair=...`）。
3. 客户端 `createMobileCompanionClient().pairHost(ticket)` 执行严格校验：
   - 检查票据状态与过期时间（`expired` / `revoked` / 超时立即抛出 `pairing_expired`）；
   - 计算主机公钥的 SHA-256 摘要并与 `fingerprint_sha256` 比对，不匹配立即 Fail-Closed（`fingerprint_mismatch`）；
   - 通过 **X25519 → HKDF-SHA256 → AES-256-GCM** 派生会话密钥，每条信封携带单调 `seq` 与 AAD（`sender_device_ref:seq`），接收端通过 `ReplayWindow`（默认窗口 64）拒绝重放与篡改。

### 3.2 传输选择与多机切换

- **同 Wi-Fi 优先 `lan_direct`**：`selectTransport()` 依次探测 `ticket.lan_endpoints`，可达时直接走局域网低延迟通道。
- **离家自动切 `e2ee_relay`**：当 Wi-Fi 切换至 4G/5G 或局域网不可达时，自动无缝回落到 `ticket.relay_url` 公网中继；中继仅透传 AES-256-GCM 密文信封，无法解密业务载荷。
- **多台电脑一键切换**：同一部手机可保存多台已配对电脑的 `PairedHostSession[]`，点击顶部 `MobileHostBanner` 即可一键切换活跃电脑，无需重新派生密钥。

---

## 4. `since_seq` 断网续传与中断优先推送

### 4.1 单调游标事件流

后端维护带单调递增 `seq` 的环形事件缓冲区，避免手机锁屏或换网后丢消息：

- **SSE 实时流**：`GET /v1/mobile/events/stream?since_seq=<n>`（同时支持标准 `Last-Event-ID` 请求头）。建连时立即按序补发所有 `seq > since_seq` 的增量事件，随后保持实时推送与心跳保活。
- **轮询兜底**：`GET /v1/mobile/events?since_seq=<n>`，在受限网络或代理阻断长连接时作为降级拉取接口。
- **状态总览**：`GET /v1/mobile/hosts/status` 返回电脑 Hub 在线状态、活跃 Agent/Plan 数量与最新 `head_seq`。

### 4.2 前后台与网络恢复自动续传

`apps/mobile-native/src/native-bridge.ts` 提供统一的 `subscribeAppLifecycle()` 钩子：

- **Capacitor 原生壳**：监听 `App.appStateChange`（回前台）与 `Network.networkStatusChange`（断网恢复），自动携带最新 `sinceSeq` 触发 `onResumeSync()` 重连事件流并冲刷离线发件箱。
- **PWA 浏览器**：自动降级为 `document.visibilitychange` 与 `window.online` / `window.offline`，保持一致的续传行为。

### 4.3 中断优先推送订阅

通过 `POST /v1/mobile/push/subscribe`、`GET /v1/mobile/push/subscriptions`、`DELETE /v1/mobile/push/subscribe` 管理 Web Push / APNs / FCM 订阅。默认只推送真正需要人类介入的 4 类事件（`DEFAULT_PUSH_EVENTS`）：

- `approval_required`（Tier 2 审批等待放行/打回）
- `agent_blocked`（Agent 执行阻塞需补充决策）
- `plan_ready`（执行计划就绪待确认）
- `task_completed`（任务完成并附带结果证明）

---

## 5. 离线发件箱与单手审批交互

### 5.1 离线发件箱与幂等重放

- 手机在地铁/电梯等无网场景下提交审批或追问指令时，`apps/web/src/components/mobile/offline-outbox.ts` 将指令写入本地持久化队列，并为每条指令生成唯一 `Idempotency-Key`。
- 网络恢复或切回前台时，队列按 FIFO 顺序自动冲刷至 `POST /v1/mobile/commands`；后端按 `Idempotency-Key` 幂等去重，相同 key 重放返回同一结果，确保弱网重试不会重复批准或重复派发任务。

### 5.2 单手拇指指挥台

- **底部 5 项拇指导航 Dock**：`工作台`、`对话`、`分发`、`素材`、`电脑/节点`，全量适配 `pb-[env(safe-area-inset-bottom)]` 与 `390×844` 零横向溢出。
- **中断优先审批抽屉（`MobileApprovalSheet`）**：单手拇指一键执行「批准 / 带反馈打回 / 语音追问」，所有触控热区 `>= 44px`；在 Capacitor 原生壳中触发对应 `Haptics` 轻震动反馈。

---

## 6. Capacitor 打包 iOS / Android 原生壳（`apps/mobile-native/`）

`apps/mobile-native/` 保持零重型原生依赖，不污染主仓 `bun.lock`。仅在需要构建 IPA / APK 的开发机上按需拉取 Capacitor 工具链。

### 6.1 核心配置与桥接能力

- **`apps/mobile-native/capacitor.config.ts`**：
  - `appId: 'dev.yeisme.lares.companion'`、`appName: 'Lares'`、`webDir: '../web/dist'`
  - 强制 HTTPS（`androidScheme: 'https'`、`iosScheme: 'https'`、`cleartext: false`）
  - iOS 安全区 `contentInset: 'always'`，自定义深链协议 `lares://`
- **`apps/mobile-native/src/native-bridge.ts` 能力降级矩阵**：

| 能力 | Capacitor 原生壳（iOS / Android） | 普通浏览器 / PWA 降级行为 |
| --- | --- | --- |
| 423 锁屏生物识别解锁 | `NativeBiometric` / `BiometricAuth`（FaceID / TouchID），验证通过后才执行 `unlockHandler`（Fail-Closed） | 返回 `degraded: true`，或调用 `fallbackUnlock`（口令/会话解锁） |
| 原生推送（APNs / FCM） | `PushNotifications` 申请权限并回传 APNs/FCM token 给 `/v1/mobile/push/subscribe` | 返回 `provider: 'web_push_fallback'`，由 Service Worker Web Push 承接 |
| 前后台与网络恢复 | `App.appStateChange` + `App.appUrlOpen`（`lares://`）+ `Network.networkStatusChange` | 自动回落至 `document.visibilitychange` + `window.online/offline` |
| 审批触感反馈 | `Haptics.notification`（`SUCCESS` / `WARNING`）与 `selectionChanged` | 回落至 `navigator.vibrate`，不支持时静默 `noop` |
| E2EE 二维码扫码 | `BarcodeScanner` 扫码后直连 `MobileCompanionClient.pairHost()` | 调用 `fallbackScan` 或返回 `native_scanner_unavailable` |

### 6.2 打包步骤

**前置条件**：macOS + Xcode 15+（iOS 打包）；Android Studio + JDK 17+（Android 打包）；主仓已完成 `bun install --frozen-lockfile`。

```bash
# 1. 构建纯静态 Web SPA 产物（生成 apps/web/dist）
bun run build:web

# 2. 进入原生壳目录并按需安装 Capacitor 运行时与插件（不改动主仓根目录 bun.lock）
cd apps/mobile-native
npm install --no-save \
  @capacitor/core @capacitor/cli @capacitor/ios @capacitor/android \
  @capacitor/app @capacitor/network @capacitor/push-notifications @capacitor/haptics

# 3. 首次初始化原生工程（生成 ios/ 与 android/ 目录，建议保持在本地构建环境）
bun run add:ios
bun run add:android

# 4. 每次更新前端代码后同步 apps/web/dist 到原生壳
bun run build:web
bun run sync

# 5. 打开 Xcode / Android Studio 进行签名与真机打包
bun run ios
bun run android
```

> iOS 真机启用 `lares://` 深链与 APNs 推送时，请在 Xcode 的 **Signing & Capabilities** 中开启 **Push Notifications**、**Background Modes (Remote notifications)**，并在 `Info.plist` 中确认 URL Scheme `lares` 与 `NSFaceIDUsageDescription` / `NSCameraUsageDescription`。

---

## 7. 验证与排障清单

```bash
# 原生桥接单测与类型检查
bun test apps/mobile-native/tests/native-bridge.test.ts
bun run --cwd apps/mobile-native typecheck

# 仓内统一门禁（禁止 -race）
bun run typecheck
bun run lint
node scripts/check-docs.mjs
node scripts/check-ui-selectors.mjs
```

常见问题：

1. **收到 HTTP 423 Locked**：电脑 Hub 处于锁屏保护态，属预期 Fail-Closed 行为；在原生壳中触发 FaceID/TouchID 解锁或通过口令解锁后再重试。
2. **离开家庭 Wi-Fi 后连接状态变为「E2EE 中继」**：属预期自动降级，端到端加密语义不变；回到同 Wi-Fi 后重新探测即恢复 `lan_direct`。
3. **离线发件箱条数未清零**：先查看 `GET /v1/mobile/hosts/status` 确认电脑 Hub 在线，再下拉刷新或切换前后台触发 `onResumeSync` 对账（状态未知只对账，不清空未确认指令）。
