import { describe, expect, it } from 'bun:test'
import config from '../capacitor.config'
import {
  DEFAULT_PUSH_EVENTS,
  createLaresNativeBridge,
  detectNativeEnvironment,
  parsePairingQrPayload,
  registerNativePush,
  scanPairingQrAndPair,
  subscribeAppLifecycle,
  triggerHaptic,
  unlockWithBiometrics,
  type NativeWindowLike,
  type PushNotificationActionPayload,
  type PushNotificationPayload,
  type ResumeSyncContext,
} from '../src/native-bridge'
import {
  createMobileCompanionClient,
  createMobileIdentity,
} from '../../mobile/src/e2ee-pairing'

function createMockCapacitorWindow(platform: 'ios' | 'android' = 'ios') {
  const appListeners = new Map<string, Array<(payload: unknown) => void>>()
  const networkListeners = new Map<string, Array<(payload: unknown) => void>>()
  const pushListeners = new Map<string, Array<(payload: unknown) => void>>()

  const calls = {
    biometricVerify: [] as Array<Record<string, unknown>>,
    pushRegisterCount: 0,
    hapticNotifications: [] as string[],
    hapticImpacts: [] as string[],
    hapticSelections: 0,
    scanCount: 0,
    removedListeners: 0,
  }

  let biometricAvailable = true
  let biometricShouldFail = false
  let pushPermission: 'granted' | 'denied' = 'granted'
  let nextScanResult: string | undefined

  const addListenerTo = (
    bucket: Map<string, Array<(payload: unknown) => void>>,
    event: string,
    fn: (payload: unknown) => void,
  ) => {
    const list = bucket.get(event) ?? []
    list.push(fn)
    bucket.set(event, list)
    return {
      remove: () => {
        calls.removedListeners += 1
        const current = bucket.get(event) ?? []
        bucket.set(
          event,
          current.filter((item) => item !== fn),
        )
      },
    }
  }

  const win: NativeWindowLike = {
    Capacitor: {
      isNativePlatform: () => true,
      getPlatform: () => platform,
      isPluginAvailable: (name: string) =>
        ['App', 'Network', 'PushNotifications', 'Haptics', 'NativeBiometric', 'BarcodeScanner'].includes(name),
      Plugins: {
        NativeBiometric: {
          isAvailable: async () => ({
            isAvailable: biometricAvailable,
            biometryType: platform === 'ios' ? 'faceId' : 'fingerprint',
          }),
          verifyIdentity: async (opts) => {
            calls.biometricVerify.push(opts as unknown as Record<string, unknown>)
            if (biometricShouldFail) throw new Error('user_cancelled_biometrics')
          },
        },
        PushNotifications: {
          checkPermissions: async () => ({ receive: 'prompt' }),
          requestPermissions: async () => ({ receive: pushPermission }),
          register: async () => {
            calls.pushRegisterCount += 1
            for (const fn of pushListeners.get('registration') ?? []) {
              fn({ value: platform === 'ios' ? 'apns-device-token-fixture' : 'fcm-device-token-fixture' })
            }
          },
          addListener: (event: string, fn: (payload: never) => void) =>
            addListenerTo(pushListeners, event, fn as (payload: unknown) => void),
        },
        App: {
          addListener: (event: string, fn: (payload: never) => void) =>
            addListenerTo(appListeners, event, fn as (payload: unknown) => void),
        },
        Network: {
          addListener: (event: string, fn: (payload: never) => void) =>
            addListenerTo(networkListeners, event, fn as (payload: unknown) => void),
        },
        Haptics: {
          notification: async ({ type }) => {
            calls.hapticNotifications.push(type)
          },
          impact: async ({ style }) => {
            calls.hapticImpacts.push(style)
          },
          selectionChanged: async () => {
            calls.hapticSelections += 1
          },
        },
        BarcodeScanner: {
          checkPermissions: async () => ({ camera: 'granted' }),
          requestPermissions: async () => ({ camera: 'granted' }),
          scan: async () => {
            calls.scanCount += 1
            return { barcodes: nextScanResult ? [{ rawValue: nextScanResult }] : [] }
          },
        },
      },
    },
  }

  return {
    win,
    calls,
    setBiometricAvailable: (v: boolean) => {
      biometricAvailable = v
    },
    setBiometricShouldFail: (v: boolean) => {
      biometricShouldFail = v
    },
    setPushPermission: (v: 'granted' | 'denied') => {
      pushPermission = v
    },
    setNextScanResult: (v: string | undefined) => {
      nextScanResult = v
    },
    emitApp: (event: string, payload: unknown) => {
      for (const fn of appListeners.get(event) ?? []) fn(payload)
    },
    emitNetwork: (event: string, payload: unknown) => {
      for (const fn of networkListeners.get(event) ?? []) fn(payload)
    },
    emitPush: (event: string, payload: unknown) => {
      for (const fn of pushListeners.get(event) ?? []) fn(payload)
    },
  }
}

describe('capacitor.config.ts', () => {
  it('reuses apps/web/dist with Lares identity, HTTPS server policy, safe area and lares:// scheme', () => {
    expect(config.appId).toBe('dev.yeisme.lares.companion')
    expect(config.appName).toBe('Lares')
    expect(config.webDir).toBe('../web/dist')
    expect(config.server.androidScheme).toBe('https')
    expect(config.server.iosScheme).toBe('https')
    expect(config.server.cleartext).toBe(false)
    expect(config.ios.scheme).toBe('lares')
    expect(config.ios.contentInset).toBe('always')
    expect(config.plugins.App.customUrlScheme).toBe('lares')
  })
})

describe('detectNativeEnvironment', () => {
  it('detects standard PWA browser when window.Capacitor is absent', () => {
    const env = detectNativeEnvironment({})
    expect(env).toEqual({ isNative: false, platform: 'web', availablePlugins: [] })
  })

  it('detects Capacitor iOS/Android shell and available plugins', () => {
    const mock = createMockCapacitorWindow('ios')
    const env = detectNativeEnvironment(mock.win)
    expect(env.isNative).toBe(true)
    expect(env.platform).toBe('ios')
    expect(env.availablePlugins).toContain('NativeBiometric')
    expect(env.availablePlugins).toContain('PushNotifications')
    expect(env.availablePlugins).toContain('Haptics')
  })
})

describe('biometric unlock for Lares 423 lockscreen', () => {
  it('degrades gracefully in PWA browser without throwing', async () => {
    const res = await unlockWithBiometrics({ win: {} })
    expect(res).toEqual({
      unlocked: false,
      degraded: true,
      method: 'none',
      reason: 'biometrics_unavailable_in_pwa',
    })

    const withFallback = await unlockWithBiometrics({
      win: {},
      fallbackUnlock: async () => true,
    })
    expect(withFallback).toEqual({
      unlocked: true,
      degraded: true,
      method: 'fallback',
      reason: undefined,
    })
  })

  it('verifies FaceID in Capacitor shell and invokes Lares 423 unlock handler', async () => {
    const mock = createMockCapacitorWindow('ios')
    let serverUnlocked = false
    const res = await unlockWithBiometrics({
      win: mock.win,
      reason: '解锁 Lares 423 锁屏',
      unlockHandler: async () => {
        serverUnlocked = true
        return true
      },
    })
    expect(res.unlocked).toBe(true)
    expect(res.degraded).toBe(false)
    expect(res.method).toBe('biometric')
    expect(res.biometryType).toBe('faceId')
    expect(serverUnlocked).toBe(true)
    expect(mock.calls.biometricVerify).toHaveLength(1)
  })

  it('fails closed when biometric verification is cancelled and never invokes unlockHandler', async () => {
    const mock = createMockCapacitorWindow('ios')
    mock.setBiometricShouldFail(true)
    let serverUnlocked = false
    const res = await unlockWithBiometrics({
      win: mock.win,
      unlockHandler: async () => {
        serverUnlocked = true
      },
    })
    expect(res.unlocked).toBe(false)
    expect(res.degraded).toBe(false)
    expect(res.reason).toBe('user_cancelled_biometrics')
    expect(serverUnlocked).toBe(false)
  })
})

describe('native push registration (APNs / FCM)', () => {
  it('degrades to web_push_fallback in PWA browser', async () => {
    const tokens: unknown[] = []
    const handle = await registerNativePush({
      win: {},
      onToken: (t) => {
        tokens.push(t)
      },
    })
    expect(handle.registered).toBe(false)
    expect(handle.degraded).toBe(true)
    expect(handle.provider).toBe('web_push_fallback')
    expect(tokens).toHaveLength(0)
    await handle.dispose()
  })

  it('registers APNs on iOS and FCM on Android with interrupt-first default events', async () => {
    const iosMock = createMockCapacitorWindow('ios')
    const iosTokens: Array<{ token: string; platform: string; provider: string; events: readonly string[] }> = []
    const received: PushNotificationPayload[] = []
    const actions: PushNotificationActionPayload[] = []

    const iosHandle = await registerNativePush({
      win: iosMock.win,
      onToken: (reg) => {
        iosTokens.push(reg)
      },
      onNotificationReceived: (n) => received.push(n),
      onNotificationAction: (a) => actions.push(a),
    })

    expect(iosHandle.registered).toBe(true)
    expect(iosHandle.provider).toBe('apns')
    expect(iosMock.calls.pushRegisterCount).toBe(1)
    expect(iosTokens).toEqual([
      {
        token: 'apns-device-token-fixture',
        platform: 'ios',
        provider: 'apns',
        events: DEFAULT_PUSH_EVENTS,
      },
    ])

    iosMock.emitPush('pushNotificationReceived', { id: 'p1', title: '需要 Tier 2 审批' })
    iosMock.emitPush('pushNotificationActionPerformed', {
      actionId: 'tap',
      notification: { id: 'p1', data: { route: '/dispatch' } },
    })
    expect(received).toHaveLength(1)
    expect(actions[0]?.notification.data?.route).toBe('/dispatch')
    await iosHandle.dispose()
    expect(iosMock.calls.removedListeners).toBe(4)

    const androidMock = createMockCapacitorWindow('android')
    const androidTokens: string[] = []
    const androidHandle = await registerNativePush({
      win: androidMock.win,
      onToken: (reg) => {
        expect(reg.provider).toBe('fcm')
        androidTokens.push(reg.token)
      },
    })
    expect(androidHandle.provider).toBe('fcm')
    expect(androidTokens).toEqual(['fcm-device-token-fixture'])
    await androidHandle.dispose()
  })

  it('fails closed when push permission is denied', async () => {
    const mock = createMockCapacitorWindow('ios')
    mock.setPushPermission('denied')
    const handle = await registerNativePush({
      win: mock.win,
      onToken: () => undefined,
    })
    expect(handle.registered).toBe(false)
    expect(handle.reason).toBe('permission_denied')
    expect(mock.calls.pushRegisterCount).toBe(0)
  })
})

describe('appStateChange and network recovery (since_seq cursor resume)', () => {
  it('triggers onResumeSync on Capacitor foreground resume and network reconnect, plus lares:// deep links', async () => {
    const mock = createMockCapacitorWindow('ios')
    let lastSeq = 42
    const resumes: ResumeSyncContext[] = []
    const deepLinks: string[] = []
    let backgroundCount = 0
    let offlineCount = 0

    const handle = await subscribeAppLifecycle({
      win: mock.win,
      getLastSeq: () => lastSeq,
      onResumeSync: (ctx) => {
        resumes.push(ctx)
      },
      onBackground: () => {
        backgroundCount += 1
      },
      onOffline: () => {
        offlineCount += 1
      },
      onDeepLink: (url) => {
        deepLinks.push(url)
      },
    })

    expect(handle.isNative).toBe(true)

    mock.emitApp('appStateChange', { isActive: false })
    lastSeq = 47
    mock.emitApp('appStateChange', { isActive: true })
    mock.emitNetwork('networkStatusChange', { connected: false, connectionType: 'none' })
    mock.emitNetwork('networkStatusChange', { connected: true, connectionType: 'wifi' })
    mock.emitApp('appUrlOpen', { url: 'lares://pair?pair=ABCD-EFGH' })

    expect(backgroundCount).toBe(1)
    expect(offlineCount).toBe(1)
    expect(resumes).toEqual([
      { trigger: 'foreground', sinceSeq: 47, connectionType: undefined },
      { trigger: 'network_reconnect', sinceSeq: 47, connectionType: 'wifi' },
    ])
    expect(deepLinks).toEqual(['lares://pair?pair=ABCD-EFGH'])

    await handle.dispose()
    mock.emitApp('appStateChange', { isActive: true })
    expect(resumes).toHaveLength(2)
  })

  it('falls back to visibilitychange and window online/offline in PWA browser', async () => {
    const docListeners = new Map<string, Set<() => void>>()
    const winListeners = new Map<string, Set<() => void>>()
    let visibilityState = 'visible'

    const pwaWin: NativeWindowLike = {
      document: {
        get visibilityState() {
          return visibilityState
        },
        addEventListener: (type, fn) => {
          const set = docListeners.get(type) ?? new Set()
          set.add(fn)
          docListeners.set(type, set)
        },
        removeEventListener: (type, fn) => {
          docListeners.get(type)?.delete(fn)
        },
      },
      addEventListener: (type, fn) => {
        const set = winListeners.get(type) ?? new Set()
        set.add(fn)
        winListeners.set(type, set)
      },
      removeEventListener: (type, fn) => {
        winListeners.get(type)?.delete(fn)
      },
    }

    const resumes: ResumeSyncContext[] = []
    let backgrounds = 0
    const handle = await subscribeAppLifecycle({
      win: pwaWin,
      getLastSeq: () => 99,
      onResumeSync: (ctx) => {
        resumes.push(ctx)
      },
      onBackground: () => {
        backgrounds += 1
      },
    })

    expect(handle.isNative).toBe(false)
    visibilityState = 'hidden'
    for (const fn of docListeners.get('visibilitychange') ?? []) fn()
    visibilityState = 'visible'
    for (const fn of docListeners.get('visibilitychange') ?? []) fn()
    for (const fn of winListeners.get('online') ?? []) fn()

    expect(backgrounds).toBe(1)
    expect(resumes).toEqual([
      { trigger: 'foreground', sinceSeq: 99, connectionType: undefined },
      { trigger: 'network_reconnect', sinceSeq: 99, connectionType: undefined },
    ])

    await handle.dispose()
    for (const fn of winListeners.get('online') ?? []) fn()
    expect(resumes).toHaveLength(2)
  })
})

describe('haptics feedback', () => {
  it('invokes Capacitor Haptics plugin for approval approve / reject / selection', async () => {
    const mock = createMockCapacitorWindow('ios')
    const r1 = await triggerHaptic('approval_approve', mock.win)
    const r2 = await triggerHaptic('approval_reject', mock.win)
    const r3 = await triggerHaptic('selection', mock.win)
    const r4 = await triggerHaptic('impact_light', mock.win)

    expect(r1).toEqual({ triggered: true, degraded: false, channel: 'capacitor' })
    expect(r2).toEqual({ triggered: true, degraded: false, channel: 'capacitor' })
    expect(r3).toEqual({ triggered: true, degraded: false, channel: 'capacitor' })
    expect(r4).toEqual({ triggered: true, degraded: false, channel: 'capacitor' })
    expect(mock.calls.hapticNotifications).toEqual(['SUCCESS', 'WARNING'])
    expect(mock.calls.hapticSelections).toBe(1)
    expect(mock.calls.hapticImpacts).toEqual(['LIGHT'])
  })

  it('degrades to navigator.vibrate or silent noop in PWA browser', async () => {
    const vibrated: Array<number | number[]> = []
    const withVibrate: NativeWindowLike = {
      navigator: {
        vibrate: (pattern) => {
          vibrated.push(pattern)
          return true
        },
      },
    }
    const r1 = await triggerHaptic('approval_approve', withVibrate)
    expect(r1).toEqual({ triggered: true, degraded: true, channel: 'vibrate' })
    expect(vibrated).toEqual([15])

    const r2 = await triggerHaptic('approval_reject', {})
    expect(r2).toEqual({ triggered: false, degraded: true, channel: 'noop' })
  })
})

describe('QR pairing bridge with apps/mobile/src/e2ee-pairing.ts', () => {
  it('parses direct JSON tickets, lares:// base64 ticket URIs, and short pair codes', () => {
    const rawTicket = { schema: 'assistant.pairing_ticket.v1', ticket_id: 'host-1' }
    expect(parsePairingQrPayload(JSON.stringify(rawTicket))).toEqual({
      kind: 'ticket',
      ticket: rawTicket,
    })

    const b64 = btoa(JSON.stringify(rawTicket)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    expect(parsePairingQrPayload(`lares://pair?ticket=${b64}`)).toEqual({
      kind: 'ticket',
      ticket: rawTicket,
    })

    expect(parsePairingQrPayload('https://lares.example.com/?pair=ABCD-EFGH#/dispatch')).toEqual({
      kind: 'pairing_code',
      code: 'ABCD-EFGH',
      rawUrl: 'https://lares.example.com/?pair=ABCD-EFGH#/dispatch',
    })

    expect(parsePairingQrPayload('not-a-valid-qr').kind).toBe('invalid')
  })

  it('scans a native QR code and pairs a real X25519 E2EE session via MobileCompanionClient', async () => {
    const hostIdentity = await createMobileIdentity()
    const client = await createMobileCompanionClient({
      lanReachable: async () => true,
    })

    const ticket = {
      schema: 'assistant.pairing_ticket.v1',
      ticket_id: 'macbook-studio-01',
      pairing_code: '482913',
      host_label: 'Yeisme Mac Studio',
      public_key_x25519: hostIdentity.public_key_x25519,
      fingerprint_sha256: hostIdentity.fingerprint_sha256,
      lan_endpoints: ['https://192.168.1.20:4319'],
      relay_url: 'wss://relay.lares.example/e2ee',
      expires_at: new Date(Date.now() + 5 * 60_000).toISOString(),
      status: 'pending',
    }

    const mock = createMockCapacitorWindow('ios')
    mock.setNextScanResult(JSON.stringify(ticket))

    const bridge = createLaresNativeBridge(mock.win)
    const result = await bridge.scanPairingQrAndPair({ pairingClient: client })

    expect(result.ok).toBe(true)
    expect(result.degraded).toBe(false)
    expect(result.session?.device_ref).toBe('macbook-studio-01')
    expect(result.session?.host_label).toBe('Yeisme Mac Studio')
    expect(result.session?.transport).toBe('lan_direct')
    expect(result.session?.fingerprint_verified).toBe(true)
    expect(mock.calls.scanCount).toBe(1)
    expect(mock.calls.hapticNotifications).toEqual(['SUCCESS'])

    client.dispose()
  })

  it('degrades cleanly in PWA browser when native scanner is absent', async () => {
    const res = await scanPairingQrAndPair({ win: {} })
    expect(res).toEqual({
      ok: false,
      degraded: true,
      reason: 'native_scanner_unavailable',
    })
  })
})
