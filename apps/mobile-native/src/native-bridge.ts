/**
 * Type-safe, zero-hard-dependency native bridge for Lares Mobile Companion.
 *
 * Detects `window.Capacitor` at runtime:
 * - Inside the Capacitor iOS/Android shell: invokes native plugins for FaceID/TouchID 423 unlock,
 *   APNs/FCM push registration, app foreground/network recovery (`since_seq` resume), Haptics,
 *   and native QR scanning for E2EE pairing (`apps/mobile/src/e2ee-pairing.ts`).
 * - Inside a standard mobile browser / PWA: degrades gracefully without throwing or importing
 *   native plugin packages.
 */

export type NativePlatform = 'ios' | 'android' | 'web'

export const DEFAULT_PUSH_EVENTS = [
  'approval_required',
  'agent_blocked',
  'plan_ready',
  'task_completed',
] as const

export type MobilePushEventKind = (typeof DEFAULT_PUSH_EVENTS)[number] | (string & {})

export interface PluginListenerHandleLike {
  remove: () => Promise<void> | void
}

export interface CapacitorAppPluginLike {
  addListener(
    eventName: 'appStateChange',
    listenerFunc: (state: { isActive: boolean }) => void,
  ): Promise<PluginListenerHandleLike> | PluginListenerHandleLike
  addListener(
    eventName: 'appUrlOpen',
    listenerFunc: (event: { url: string }) => void,
  ): Promise<PluginListenerHandleLike> | PluginListenerHandleLike
}

export interface CapacitorNetworkPluginLike {
  getStatus?: () => Promise<{ connected: boolean; connectionType?: string }>
  addListener(
    eventName: 'networkStatusChange',
    listenerFunc: (status: { connected: boolean; connectionType?: string }) => void,
  ): Promise<PluginListenerHandleLike> | PluginListenerHandleLike
}

export interface CapacitorPushPluginLike {
  checkPermissions?: () => Promise<{ receive: 'prompt' | 'granted' | 'denied' | string }>
  requestPermissions: () => Promise<{ receive: 'prompt' | 'granted' | 'denied' | string }>
  register: () => Promise<void>
  addListener(
    eventName: 'registration',
    listenerFunc: (token: { value: string }) => void,
  ): Promise<PluginListenerHandleLike> | PluginListenerHandleLike
  addListener(
    eventName: 'registrationError',
    listenerFunc: (error: unknown) => void,
  ): Promise<PluginListenerHandleLike> | PluginListenerHandleLike
  addListener(
    eventName: 'pushNotificationReceived',
    listenerFunc: (notification: PushNotificationPayload) => void,
  ): Promise<PluginListenerHandleLike> | PluginListenerHandleLike
  addListener(
    eventName: 'pushNotificationActionPerformed',
    listenerFunc: (action: PushNotificationActionPayload) => void,
  ): Promise<PluginListenerHandleLike> | PluginListenerHandleLike
}

export interface CapacitorHapticsPluginLike {
  impact?: (options: { style: 'HEAVY' | 'MEDIUM' | 'LIGHT' }) => Promise<void>
  notification?: (options: { type: 'SUCCESS' | 'WARNING' | 'ERROR' }) => Promise<void>
  selectionChanged?: () => Promise<void>
}

export interface CapacitorBiometricPluginLike {
  isAvailable: () => Promise<{ isAvailable: boolean; biometryType?: string | number }>
  verifyIdentity: (options: {
    reason: string
    title?: string
    subtitle?: string
    useFallback?: boolean
  }) => Promise<void | { verified?: boolean }>
}

export interface CapacitorBarcodeScannerPluginLike {
  checkPermissions?: () => Promise<{ camera?: string }>
  requestPermissions?: () => Promise<{ camera?: string }>
  scan?: () => Promise<{ barcodes?: Array<{ rawValue?: string; displayValue?: string }> }>
  scanBarcode?: () => Promise<{ ScanResult?: string }>
}

export interface CapacitorPluginRegistryLike {
  App?: CapacitorAppPluginLike
  Network?: CapacitorNetworkPluginLike
  PushNotifications?: CapacitorPushPluginLike
  Haptics?: CapacitorHapticsPluginLike
  NativeBiometric?: CapacitorBiometricPluginLike
  BiometricAuth?: CapacitorBiometricPluginLike
  BarcodeScanner?: CapacitorBarcodeScannerPluginLike
  CapacitorBarcodeScanner?: CapacitorBarcodeScannerPluginLike
  [pluginName: string]: unknown
}

export interface CapacitorGlobalLike {
  isNativePlatform?: () => boolean
  getPlatform?: () => string
  isPluginAvailable?: (name: string) => boolean
  Plugins?: CapacitorPluginRegistryLike
}

export interface NativeDocumentLike {
  visibilityState?: string
  addEventListener: (type: string, listener: () => void) => void
  removeEventListener: (type: string, listener: () => void) => void
}

export interface NativeNavigatorLike {
  vibrate?: (pattern: number | number[]) => boolean
  onLine?: boolean
}

export interface NativeWindowLike {
  Capacitor?: CapacitorGlobalLike
  document?: NativeDocumentLike
  navigator?: NativeNavigatorLike
  addEventListener?: (type: string, listener: () => void) => void
  removeEventListener?: (type: string, listener: () => void) => void
}

export interface NativeEnvironment {
  isNative: boolean
  platform: NativePlatform
  availablePlugins: string[]
}

const KNOWN_PLUGINS = [
  'App',
  'Network',
  'PushNotifications',
  'Haptics',
  'NativeBiometric',
  'BiometricAuth',
  'BarcodeScanner',
  'CapacitorBarcodeScanner',
] as const

function resolveWindow(win?: NativeWindowLike): NativeWindowLike | undefined {
  if (win) return win
  if (typeof globalThis !== 'undefined' && 'window' in globalThis) {
    return (globalThis as unknown as { window?: NativeWindowLike }).window
  }
  return undefined
}

export function getCapacitorRuntime(win?: NativeWindowLike): CapacitorGlobalLike | undefined {
  return resolveWindow(win)?.Capacitor
}

function normalizePlatform(raw: string | undefined): NativePlatform {
  if (raw === 'ios' || raw === 'android') return raw
  return 'web'
}

export function detectNativeEnvironment(win?: NativeWindowLike): NativeEnvironment {
  const cap = getCapacitorRuntime(win)
  if (!cap) {
    return { isNative: false, platform: 'web', availablePlugins: [] }
  }
  const platform = normalizePlatform(cap.getPlatform?.())
  const isNative =
    typeof cap.isNativePlatform === 'function' ? Boolean(cap.isNativePlatform()) : platform !== 'web'
  const availablePlugins = KNOWN_PLUGINS.filter((name) => {
    if (typeof cap.isPluginAvailable === 'function') {
      try {
        if (cap.isPluginAvailable(name)) return true
      } catch {
        // fall back to registry inspection
      }
    }
    return Boolean(cap.Plugins?.[name])
  })
  return { isNative, platform, availablePlugins }
}

// ---------------------------------------------------------------------------
// 1. Biometric unlock (FaceID / TouchID) for Lares HTTP 423 lockscreen
// ---------------------------------------------------------------------------

export interface BiometricUnlockOptions {
  /** Prompt shown to the user by FaceID / TouchID / Android BiometricPrompt. */
  reason?: string
  title?: string
  subtitle?: string
  /** Allow OS passcode fallback inside the native biometric sheet. */
  useFallback?: boolean
  /**
   * Callback executed ONLY after biometric verification succeeds (e.g. POST /v1/auth/unlock
   * after receiving HTTP 423). Never called when verification fails or is cancelled.
   */
  unlockHandler?: () => Promise<boolean | void> | boolean | void
  /** Optional fallback handler used when running in a PWA browser without native biometrics. */
  fallbackUnlock?: () => Promise<boolean> | boolean
  win?: NativeWindowLike
}

export interface BiometricUnlockResult {
  unlocked: boolean
  degraded: boolean
  method: 'biometric' | 'fallback' | 'none'
  biometryType?: string
  reason?: string
}

export async function unlockWithBiometrics(
  options: BiometricUnlockOptions = {},
): Promise<BiometricUnlockResult> {
  const env = detectNativeEnvironment(options.win)
  const cap = getCapacitorRuntime(options.win)
  const plugin = cap?.Plugins?.NativeBiometric ?? cap?.Plugins?.BiometricAuth

  if (!env.isNative || !plugin) {
    if (options.fallbackUnlock) {
      try {
        const ok = await options.fallbackUnlock()
        return {
          unlocked: Boolean(ok),
          degraded: true,
          method: 'fallback',
          reason: ok ? undefined : 'fallback_unlock_rejected',
        }
      } catch (err) {
        return {
          unlocked: false,
          degraded: true,
          method: 'fallback',
          reason: err instanceof Error ? err.message : 'fallback_unlock_failed',
        }
      }
    }
    return {
      unlocked: false,
      degraded: true,
      method: 'none',
      reason: 'biometrics_unavailable_in_pwa',
    }
  }

  try {
    const availability = await plugin.isAvailable()
    if (!availability?.isAvailable) {
      return {
        unlocked: false,
        degraded: true,
        method: 'none',
        reason: 'biometrics_not_enrolled',
      }
    }

    const verifyOutcome = await plugin.verifyIdentity({
      reason: options.reason ?? '验证生物识别以解除 Lares 423 锁屏保护',
      title: options.title ?? '解锁 Lares',
      subtitle: options.subtitle ?? '恢复电脑 Agent 会话与审批操作',
      useFallback: options.useFallback ?? true,
    })

    if (
      verifyOutcome &&
      typeof verifyOutcome === 'object' &&
      'verified' in verifyOutcome &&
      verifyOutcome.verified === false
    ) {
      return {
        unlocked: false,
        degraded: false,
        method: 'biometric',
        biometryType:
          availability.biometryType !== undefined ? String(availability.biometryType) : undefined,
        reason: 'biometric_verification_rejected',
      }
    }

    if (options.unlockHandler) {
      const handlerResult = await options.unlockHandler()
      if (handlerResult === false) {
        return {
          unlocked: false,
          degraded: false,
          method: 'biometric',
          biometryType:
            availability.biometryType !== undefined ? String(availability.biometryType) : undefined,
          reason: 'unlock_handler_rejected',
        }
      }
    }

    return {
      unlocked: true,
      degraded: false,
      method: 'biometric',
      biometryType:
        availability.biometryType !== undefined ? String(availability.biometryType) : undefined,
    }
  } catch (err) {
    return {
      unlocked: false,
      degraded: false,
      method: 'biometric',
      reason: err instanceof Error ? err.message : 'biometric_verification_failed',
    }
  }
}

// ---------------------------------------------------------------------------
// 2. Native Push Notifications (APNs / FCM) token registration
// ---------------------------------------------------------------------------

export interface PushNotificationPayload {
  id?: string
  title?: string
  body?: string
  data?: Record<string, unknown>
}

export interface PushNotificationActionPayload {
  actionId: string
  notification: PushNotificationPayload
}

export interface NativePushRegistrationToken {
  token: string
  platform: Exclude<NativePlatform, 'web'>
  provider: 'apns' | 'fcm'
  events: readonly MobilePushEventKind[]
}

export interface NativePushOptions {
  /** Interrupt-first event filter sent to `/v1/mobile/push/subscribe`. */
  events?: readonly MobilePushEventKind[]
  onToken: (registration: NativePushRegistrationToken) => Promise<void> | void
  onError?: (error: unknown) => void
  onNotificationReceived?: (notification: PushNotificationPayload) => void
  onNotificationAction?: (action: PushNotificationActionPayload) => void
  win?: NativeWindowLike
}

export interface NativePushHandle {
  registered: boolean
  degraded: boolean
  provider: 'apns' | 'fcm' | 'web_push_fallback'
  reason?: string
  dispose: () => Promise<void>
}

export async function registerNativePush(options: NativePushOptions): Promise<NativePushHandle> {
  const env = detectNativeEnvironment(options.win)
  const cap = getCapacitorRuntime(options.win)
  const plugin = cap?.Plugins?.PushNotifications

  if (!env.isNative || env.platform === 'web' || !plugin) {
    return {
      registered: false,
      degraded: true,
      provider: 'web_push_fallback',
      reason: 'native_push_unavailable_in_pwa',
      dispose: async () => undefined,
    }
  }

  const provider: 'apns' | 'fcm' = env.platform === 'ios' ? 'apns' : 'fcm'
  const events = options.events ?? DEFAULT_PUSH_EVENTS

  const currentPerm = plugin.checkPermissions ? await plugin.checkPermissions() : undefined
  let receiveStatus = currentPerm?.receive
  if (receiveStatus !== 'granted') {
    const requested = await plugin.requestPermissions()
    receiveStatus = requested.receive
  }

  if (receiveStatus !== 'granted') {
    return {
      registered: false,
      degraded: false,
      provider,
      reason: 'permission_denied',
      dispose: async () => undefined,
    }
  }

  const handles: PluginListenerHandleLike[] = []
  const platform = env.platform

  handles.push(
    await plugin.addListener('registration', (token) => {
      if (!token?.value) return
      void options.onToken({
        token: token.value,
        platform,
        provider,
        events,
      })
    }),
  )

  handles.push(
    await plugin.addListener('registrationError', (error) => {
      options.onError?.(error)
    }),
  )

  if (options.onNotificationReceived) {
    const onReceived = options.onNotificationReceived
    handles.push(
      await plugin.addListener('pushNotificationReceived', (notification) => {
        onReceived(notification)
      }),
    )
  }

  if (options.onNotificationAction) {
    const onAction = options.onNotificationAction
    handles.push(
      await plugin.addListener('pushNotificationActionPerformed', (action) => {
        onAction(action)
      }),
    )
  }

  await plugin.register()

  return {
    registered: true,
    degraded: false,
    provider,
    dispose: async () => {
      for (const handle of handles) {
        await handle.remove()
      }
      handles.length = 0
    },
  }
}

// ---------------------------------------------------------------------------
// 3. App lifecycle (`appStateChange`) & network recovery (`since_seq` resume)
// ---------------------------------------------------------------------------

export interface ResumeSyncContext {
  trigger: 'foreground' | 'network_reconnect'
  sinceSeq?: number
  connectionType?: string
}

export interface AppLifecycleHooks {
  /** Return the latest processed event sequence number for `GET /v1/mobile/events/stream?since_seq=<n>`. */
  getLastSeq?: () => number | undefined
  /** Invoked whenever the app returns to foreground or regains network connectivity. */
  onResumeSync?: (ctx: ResumeSyncContext) => Promise<void> | void
  /** Invoked when the app moves to the background. */
  onBackground?: () => void
  /** Invoked when network transitions offline. */
  onOffline?: () => void
  /** Invoked when a `lares://` deep link or universal link opens the app. */
  onDeepLink?: (url: string) => void
  win?: NativeWindowLike
}

export interface AppLifecycleHandle {
  isNative: boolean
  dispose: () => Promise<void>
}

export async function subscribeAppLifecycle(
  hooks: AppLifecycleHooks,
): Promise<AppLifecycleHandle> {
  const win = resolveWindow(hooks.win)
  const env = detectNativeEnvironment(win)
  const cap = getCapacitorRuntime(win)

  const nativeHandles: PluginListenerHandleLike[] = []
  const domCleanups: Array<() => void> = []

  const emitResume = (trigger: ResumeSyncContext['trigger'], connectionType?: string) => {
    void hooks.onResumeSync?.({
      trigger,
      sinceSeq: hooks.getLastSeq?.(),
      connectionType,
    })
  }

  if (env.isNative && cap?.Plugins?.App) {
    nativeHandles.push(
      await cap.Plugins.App.addListener('appStateChange', (state) => {
        if (state.isActive) emitResume('foreground')
        else hooks.onBackground?.()
      }),
    )
    if (hooks.onDeepLink) {
      const onDeepLink = hooks.onDeepLink
      nativeHandles.push(
        await cap.Plugins.App.addListener('appUrlOpen', (event) => {
          if (event?.url) onDeepLink(event.url)
        }),
      )
    }
  } else if (win?.document) {
    const doc = win.document
    const onVisibility = () => {
      if (doc.visibilityState === 'visible') emitResume('foreground')
      else hooks.onBackground?.()
    }
    doc.addEventListener('visibilitychange', onVisibility)
    domCleanups.push(() => doc.removeEventListener('visibilitychange', onVisibility))
  }

  if (env.isNative && cap?.Plugins?.Network) {
    nativeHandles.push(
      await cap.Plugins.Network.addListener('networkStatusChange', (status) => {
        if (status.connected) emitResume('network_reconnect', status.connectionType)
        else hooks.onOffline?.()
      }),
    )
  } else if (win?.addEventListener && win?.removeEventListener) {
    const onOnline = () => emitResume('network_reconnect')
    const onOffline = () => hooks.onOffline?.()
    win.addEventListener('online', onOnline)
    win.addEventListener('offline', onOffline)
    domCleanups.push(() => {
      win.removeEventListener?.('online', onOnline)
      win.removeEventListener?.('offline', onOffline)
    })
  }

  return {
    isNative: env.isNative,
    dispose: async () => {
      for (const handle of nativeHandles) {
        await handle.remove()
      }
      nativeHandles.length = 0
      for (const cleanup of domCleanups) {
        cleanup()
      }
      domCleanups.length = 0
    },
  }
}

// ---------------------------------------------------------------------------
// 4. Haptics feedback (approval approve / reject / selection)
// ---------------------------------------------------------------------------

export type HapticFeedbackKind =
  | 'approval_approve'
  | 'approval_reject'
  | 'selection'
  | 'impact_light'
  | 'impact_medium'

export interface HapticResult {
  triggered: boolean
  degraded: boolean
  channel: 'capacitor' | 'vibrate' | 'noop'
}

const PWA_VIBRATE_PATTERNS: Record<HapticFeedbackKind, number | number[]> = {
  approval_approve: 15,
  approval_reject: [20, 40, 20],
  selection: 8,
  impact_light: 10,
  impact_medium: 22,
}

export async function triggerHaptic(
  kind: HapticFeedbackKind,
  win?: NativeWindowLike,
): Promise<HapticResult> {
  const resolvedWin = resolveWindow(win)
  const env = detectNativeEnvironment(resolvedWin)
  const haptics = getCapacitorRuntime(resolvedWin)?.Plugins?.Haptics

  if (env.isNative && haptics) {
    try {
      if (kind === 'approval_approve' && haptics.notification) {
        await haptics.notification({ type: 'SUCCESS' })
        return { triggered: true, degraded: false, channel: 'capacitor' }
      }
      if (kind === 'approval_reject' && haptics.notification) {
        await haptics.notification({ type: 'WARNING' })
        return { triggered: true, degraded: false, channel: 'capacitor' }
      }
      if (kind === 'selection' && haptics.selectionChanged) {
        await haptics.selectionChanged()
        return { triggered: true, degraded: false, channel: 'capacitor' }
      }
      if (haptics.impact) {
        await haptics.impact({ style: kind === 'impact_medium' || kind === 'approval_reject' ? 'MEDIUM' : 'LIGHT' })
        return { triggered: true, degraded: false, channel: 'capacitor' }
      }
    } catch {
      return { triggered: false, degraded: true, channel: 'noop' }
    }
  }

  const vibrate = resolvedWin?.navigator?.vibrate
  if (typeof vibrate === 'function') {
    const ok = vibrate.call(resolvedWin?.navigator, PWA_VIBRATE_PATTERNS[kind])
    return { triggered: Boolean(ok), degraded: true, channel: 'vibrate' }
  }

  return { triggered: false, degraded: true, channel: 'noop' }
}

// ---------------------------------------------------------------------------
// 5. QR code pairing bridge (`apps/mobile/src/e2ee-pairing.ts`)
// ---------------------------------------------------------------------------

/** Structural match for `MobileCompanionClient` from `apps/mobile/src/e2ee-pairing.ts`. */
export interface PairingClientLike<TSession = unknown> {
  pairHost(rawTicket: unknown, options?: { allowUnverified?: boolean }): Promise<TSession>
}

export type ParsedPairingQr =
  | { kind: 'ticket'; ticket: Record<string, unknown> }
  | { kind: 'pairing_code'; code: string; rawUrl: string }
  | { kind: 'invalid'; reason: string }

function decodeBase64Utf8(value: string): string | undefined {
  try {
    const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
    const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4))
    const binary = atob(normalized + pad)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    return new TextDecoder().decode(bytes)
  } catch {
    return undefined
  }
}

function tryParseJsonRecord(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // not JSON
  }
  return undefined
}

/**
 * Parse raw QR text from a Lares desktop pairing code into either:
 * - an `assistant.pairing_ticket.v1` object for `MobileCompanionClient.pairHost()`, or
 * - a short `pair` code extracted from `lares://pair?pair=...` / `https://...?pair=...`.
 */
export function parsePairingQrPayload(raw: string): ParsedPairingQr {
  const trimmed = raw.trim()
  if (!trimmed) return { kind: 'invalid', reason: 'empty_qr_payload' }

  const directJson = tryParseJsonRecord(trimmed)
  if (directJson) return { kind: 'ticket', ticket: directJson }

  if (trimmed.startsWith('lares://') || trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    try {
      const url = new URL(trimmed)
      const ticketParam = url.searchParams.get('ticket') ?? url.searchParams.get('data')
      if (ticketParam) {
        const directParamJson = tryParseJsonRecord(ticketParam)
        if (directParamJson) return { kind: 'ticket', ticket: directParamJson }
        const decoded = decodeBase64Utf8(ticketParam)
        const decodedJson = decoded ? tryParseJsonRecord(decoded) : undefined
        if (decodedJson) return { kind: 'ticket', ticket: decodedJson }
        return { kind: 'invalid', reason: 'malformed_ticket_param' }
      }
      const pairCode = url.searchParams.get('pair')?.trim()
      if (pairCode) {
        return { kind: 'pairing_code', code: pairCode, rawUrl: trimmed }
      }
    } catch {
      return { kind: 'invalid', reason: 'malformed_pairing_url' }
    }
  }

  return { kind: 'invalid', reason: 'unrecognized_qr_format' }
}

export interface QrPairingOptions<TSession = unknown> {
  /** E2EE pairing client created via `createMobileCompanionClient()` in `apps/mobile/src/e2ee-pairing.ts`. */
  pairingClient?: PairingClientLike<TSession>
  /** Optional fallback QR reader used in PWA browsers (e.g. BarcodeDetector / manual paste). */
  fallbackScan?: () => Promise<string | undefined> | string | undefined
  win?: NativeWindowLike
}

export interface QrPairingResult<TSession = unknown> {
  ok: boolean
  degraded: boolean
  parsed?: ParsedPairingQr
  session?: TSession
  reason?: string
}

export async function scanPairingQrAndPair<TSession = unknown>(
  options: QrPairingOptions<TSession> = {},
): Promise<QrPairingResult<TSession>> {
  const win = resolveWindow(options.win)
  const env = detectNativeEnvironment(win)
  const cap = getCapacitorRuntime(win)
  const scanner = cap?.Plugins?.BarcodeScanner ?? cap?.Plugins?.CapacitorBarcodeScanner

  let rawQr: string | undefined
  let degraded = false

  if (env.isNative && scanner) {
    try {
      if (scanner.checkPermissions && scanner.requestPermissions) {
        const perm = await scanner.checkPermissions()
        if (perm.camera !== 'granted') {
          const requested = await scanner.requestPermissions()
          if (requested.camera !== 'granted') {
            return { ok: false, degraded: false, reason: 'camera_permission_denied' }
          }
        }
      }
      if (scanner.scan) {
        const res = await scanner.scan()
        const first = res.barcodes?.[0]
        rawQr = first?.rawValue ?? first?.displayValue
      } else if (scanner.scanBarcode) {
        const res = await scanner.scanBarcode()
        rawQr = res.ScanResult
      }
    } catch (err) {
      return {
        ok: false,
        degraded: false,
        reason: err instanceof Error ? err.message : 'native_scan_failed',
      }
    }
  } else if (options.fallbackScan) {
    degraded = true
    rawQr = await options.fallbackScan()
  } else {
    return { ok: false, degraded: true, reason: 'native_scanner_unavailable' }
  }

  if (!rawQr) {
    return { ok: false, degraded, reason: 'scan_cancelled' }
  }

  const parsed = parsePairingQrPayload(rawQr)
  if (parsed.kind === 'invalid') {
    return { ok: false, degraded, parsed, reason: parsed.reason }
  }

  if (parsed.kind === 'ticket' && options.pairingClient) {
    try {
      const session = await options.pairingClient.pairHost(parsed.ticket)
      await triggerHaptic('approval_approve', win)
      return { ok: true, degraded, parsed, session }
    } catch (err) {
      await triggerHaptic('approval_reject', win)
      return {
        ok: false,
        degraded,
        parsed,
        reason: err instanceof Error ? err.message : 'e2ee_pairing_failed',
      }
    }
  }

  return { ok: true, degraded, parsed }
}

// ---------------------------------------------------------------------------
// Unified facade
// ---------------------------------------------------------------------------

export interface LaresNativeBridge {
  readonly environment: NativeEnvironment
  unlockWithBiometrics: (options?: Omit<BiometricUnlockOptions, 'win'>) => Promise<BiometricUnlockResult>
  registerNativePush: (options: Omit<NativePushOptions, 'win'>) => Promise<NativePushHandle>
  subscribeAppLifecycle: (hooks: Omit<AppLifecycleHooks, 'win'>) => Promise<AppLifecycleHandle>
  triggerHaptic: (kind: HapticFeedbackKind) => Promise<HapticResult>
  scanPairingQrAndPair: <TSession = unknown>(
    options?: Omit<QrPairingOptions<TSession>, 'win'>,
  ) => Promise<QrPairingResult<TSession>>
}

export function createLaresNativeBridge(win?: NativeWindowLike): LaresNativeBridge {
  const resolved = resolveWindow(win)
  return {
    get environment() {
      return detectNativeEnvironment(resolved)
    },
    unlockWithBiometrics: (options) => unlockWithBiometrics({ ...options, win: resolved }),
    registerNativePush: (options) => registerNativePush({ ...options, win: resolved }),
    subscribeAppLifecycle: (hooks) => subscribeAppLifecycle({ ...hooks, win: resolved }),
    triggerHaptic: (kind) => triggerHaptic(kind, resolved),
    scanPairingQrAndPair: (options) => scanPairingQrAndPair({ ...options, win: resolved }),
  }
}
