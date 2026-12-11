/// <reference types="bun" />
// This test lives in the typechecked `src/` tree (unlike the package's `tests/` dir), so it
// opts into bun's test types locally instead of widening the published library tsconfig.
import { describe, expect, test } from 'bun:test'
import { CANONICAL_UI_SSE_PATH, mapApiErrorToView, isNetworkFailure, type ApiErrorView } from './mira-error'

describe('canonical control-plane SSE path', () => {
  test('is the single canonical /v1/ui/events endpoint, not the internal audit stream', () => {
    expect(CANONICAL_UI_SSE_PATH).toBe('/v1/ui/events')
    expect(CANONICAL_UI_SSE_PATH).not.toContain('events/stream')
  })
})

describe('mapApiErrorToView: unified ApiErrorView', () => {
  const KEYS: (keyof ApiErrorView)[] = ['status', 'code', 'message', 'recovery', 'correlation_id']

  const expectWellFormed = (view: ApiErrorView) => {
    expect(Object.keys(view).sort()).toEqual([...KEYS].sort())
    for (const k of KEYS) expect(typeof view[k], `${k} must be a primitive`).not.toBe('object')
    expect(view.recovery.length).toBeGreaterThan(10)
    expect(view.message.length).toBeGreaterThan(0)
  }

  test('always returns exactly the five contract fields with non-empty, human-readable recovery', () => {
    for (const [status, payload] of [
      [401, { error: { code: 'authentication_required', message: 'A device token is required.', correlation_id: 'c-1' } }],
      [409, { error: { code: 'prompt_not_open', message: 'gone', recovery: 'refresh_transcript_then_choose', correlation_id: 'c-2' } }],
      [423, { error: { code: 'device_locked', message: 'locked', recovery: 'unlock_device' } }],
      [503, { error: { code: 'writer_unavailable', message: 'down' } }],
      [0, undefined],
      [500, 'not json'],
    ] as const) {
      expectWellFormed(mapApiErrorToView(status, payload))
    }
  })

  test('401: tells the user to sign in / re-pair, even when the body is empty', () => {
    const v = mapApiErrorToView(401, { error: { code: 'authentication_required', message: 'A device token is required.' } })
    expect(v).toMatchObject({ status: 401, code: 'authentication_required', message: 'A device token is required.' })
    expect(v.recovery).toMatch(/sign in|re-pair/i)
    expect(mapApiErrorToView(401, {}).recovery).toMatch(/sign in|re-pair/i)
    // 403 is also an auth failure and must never fall through to the generic hint.
    expect(mapApiErrorToView(403, { code: 'forbidden' }).recovery).toBe(mapApiErrorToView(401, { code: 'authentication_required' }).recovery)
  })

  test('409: every Mira conflict code gets specific, actionable guidance', () => {
    const cases: [string, RegExp][] = [
      ['SWARM_RUNTIME_UNSUPPORTED', /agy|kimi|antigravity|kimi code/i],
      ['prompt_not_open', /refresh|transcript/i],
      ['agent_blocked', /numbered|option|unblock/i],
      ['mtime_conflict', /reload|re-apply|changed/i],
    ]
    for (const [code, re] of cases) {
      const v = mapApiErrorToView(409, { error: { code, message: 'conflict', recovery: 'inspect_status' } })
      expect(v.status).toBe(409)
      expect(v.code).toBe(code)
      expect(v.recovery).toMatch(re)
    }
    // An unrecognised 409 code still gets honest "reconcile, nothing was applied" guidance.
    expect(mapApiErrorToView(409, { error: { code: 'SUBAGENT_STATE_INVALID', message: 'x' } }).recovery).toMatch(/reconcile|refresh/i)
  })

  test('423: device_locked is translated from the bare machine hint into plain language', () => {
    for (const payload of [{ error: { code: 'device_locked', message: 'Device is locked.', recovery: 'unlock_device' } }, { error: { code: 'device_locked', message: 'Device is locked.' } }, { code: 'device_locked' }]) {
      const v = mapApiErrorToView(423, payload)
      expect(v.status).toBe(423)
      expect(v.code).toBe('device_locked')
      expect(v.recovery).toMatch(/unlock/i)
      expect(v.recovery).not.toBe('unlock_device') // never leak the raw machine hint
    }
    expect(mapApiErrorToView(423, {}).code).toBe('device_locked')
  })

  test('503: control plane unavailable gives a reconnect suggestion and a stable default code', () => {
    for (const payload of [{ error: { code: 'writer_unavailable', message: 'Writer kill-switch is active.' } }, {}, { error: 'internal_error' }]) {
      const v = mapApiErrorToView(503, payload)
      expect(v.status).toBe(503)
      expect(v.recovery).toMatch(/unavailable|running|reach/i)
      expect(v.message.length).toBeGreaterThan(0)
    }
    expect(mapApiErrorToView(503, {}).code).toBe('control_plane_unavailable')
    expect(mapApiErrorToView(503, {}).message).toMatch(/unavailable/i)
    // Any other 5xx also means the control plane is down.
    expect(mapApiErrorToView(502, {}).recovery).toMatch(/unavailable|running|reach/i)
  })

  test('network failure (status 0) is fail-closed and distinct from an HTTP error', () => {
    expect(isNetworkFailure(0)).toBe(true)
    expect(isNetworkFailure(503)).toBe(false)
    const v = mapApiErrorToView(0, undefined)
    expect(v).toMatchObject({ status: 0, code: 'network_unavailable', correlation_id: '' })
    expect(v.recovery).toMatch(/network|reach|running/i)
    expect(v.recovery).not.toMatch(/sign in|unlock/i)
  })

  test('accepts every wire shape: nested envelope, flat body, string error, ApiError-like, and correlation headers', () => {
    const nested = mapApiErrorToView(409, { error: { code: 'mtime_conflict', message: 'm', correlation_id: 'corr-1' } })
    const flat = mapApiErrorToView(409, { code: 'mtime_conflict', message: 'm', correlation_id: 'corr-1' })
    expect(nested).toEqual(flat)
    expect(nested.correlation_id).toBe('corr-1')
    const camel = mapApiErrorToView(409, { code: 'mtime_conflict', message: 'm', correlationId: 'corr-2' })
    expect(camel.correlation_id).toBe('corr-2')
    expect(mapApiErrorToView(404, { error: 'not_found', message: 'nope' })).toMatchObject({ status: 404, code: 'not_found', message: 'nope' })
  })

  test('never throws on malformed input and still yields a sensible default view', () => {
    for (const [status, payload] of [[200, null], [200, 'oops'], [200, 42], [200, []], [200, { error: null }], [200, { error: 7 }], [NaN, {}], [Infinity, {}], [-1, {}]] as const) {
      const v = mapApiErrorToView(status, payload)
      expect(Number.isFinite(v.status)).toBe(true)
      expect(typeof v.code).toBe('string')
      expect(v.code.length).toBeGreaterThan(0)
      expect(v.recovery.length).toBeGreaterThan(0)
    }
    expect(mapApiErrorToView(200, null).code).toBe('request_failed')
    expect(mapApiErrorToView(NaN, null).status).toBe(0)
    expect(mapApiErrorToView(418.9, { code: 'teapot' })).toMatchObject({ status: 418, code: 'teapot' })
  })

  test('prefers a human-sentence server hint over the table, but never a bare machine hint', () => {
    const sentence = 'Rotate the device key from Settings > Devices, then retry.'
    expect(mapApiErrorToView(409, { error: { code: 'mtime_conflict', message: 'm', recovery: sentence } }).recovery).toBe(sentence)
    // A bare machine hint is a code, not guidance: it must be translated.
    expect(mapApiErrorToView(409, { error: { code: 'mtime_conflict', message: 'm', recovery: 'inspect_status' } }).recovery).not.toBe('inspect_status')
  })

  test('a quota view never fabricates data: recovery text for 5xx does not claim success', () => {
    const v = mapApiErrorToView(503, { error: { code: 'control_plane_unavailable', message: 'down' } })
    expect(`${v.message} ${v.recovery}`.toLowerCase()).not.toMatch(/mock|fallback|success/)
  })
})
