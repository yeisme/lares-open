import { expect, test } from 'bun:test';
import { RealtimeService } from '../src/realtime/index.js';
test('lock muting strips token and vision redacts', () => { const service = new RealtimeService(); service.createSession('owner'); service.onDeviceLockChanged('owner', true); expect(service.list('owner')[0].state).toBe('muted_locked'); expect(service.list('owner')[0].ephemeral_token_ref).toBeUndefined(); expect(service.extractVision('owner', { kind: 'screen', device_locked: true }, 'id').redacted).toBe(true); });
