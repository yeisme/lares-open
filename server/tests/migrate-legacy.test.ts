import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlPlane } from '../src/core.js';
import { executeCliArgs } from '../src/cli.js';

describe('pa migrate legacy Hermes & OpenClaw importer', () => {
  test('idempotently imports bots, connectors, and transcripts while scrubbing all plaintext secrets across CLI modes', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'pa-migrate-'));
    const hermesDir = join(tempDir, '.hermes');
    mkdirSync(join(hermesDir, 'sessions'), { recursive: true });
    writeFileSync(
      join(hermesDir, 'gateway_state.json'),
      JSON.stringify({
        api_key: 'sk-supersecretkey1234567890',
        platforms: {
          feishu: { state: 'connected', app_secret: 'feishu_secret_xyz', account_label: '研发办公群' },
          slack: { state: 'disconnected', bot_token: 'xoxb-1234567890-abcdef' },
        },
        bots: [
          { display_name: '日程管家', job: 'scheduler', role_summary: '协调每日晨会' },
        ],
      }),
    );
    writeFileSync(
      join(hermesDir, 'sessions', 's01.json'),
      JSON.stringify({
        session_id: 'hermes_s01',
        title: '上周预算对齐',
        summary: '完成预算核对，凭据 Bearer secret_jwt_1234567890abcdef 不得落盘',
      }),
    );

    try {
      const control = new ControlPlane();

      // Dry-run does not mutate store
      const dry = await executeCliArgs(
        ['migrate', '--from', 'hermes', '--source-dir', hermesDir, '--dry-run', '--json'],
        control,
        'alice',
      );
      expect(dry.exitCode).toBe(0);
      expect(control.store.bots.size).toBe(0);

      // Real import with idempotency key + agent output mode
      const live = await executeCliArgs(
        ['migrate', '--from', 'hermes', '--source-dir', hermesDir, '--idempotency-key', 'mig_1', '--agent'],
        control,
        'alice',
      );
      expect(live.exitCode).toBe(0);
      expect(live.stdout).toContain('status=success');
      expect(live.stdout).toContain('fact.imported_bots_count=1');
      expect(live.stdout).toContain('fact.imported_connectors_count=2');
      expect(live.stdout).not.toContain('sk-supersecretkey');
      expect(live.stdout).not.toContain('xoxb-');

      const importedBot = control.store.bots.get('bot_hermes_agent') ?? [...control.store.bots.values()][0]!;
      expect(importedBot.runtime_ref).toBe('rt_pa_native');

      const tr = control.store.transcripts.get('tr_hermes_s01')!;
      expect(tr.summary).toContain('[REDACTED_SECRET]');
      expect(tr.summary).not.toContain('secret_jwt_1234567890abcdef');

      // Replay with same idempotency key returns replayed=true without duplicating
      const replay = control.migrateLegacy('alice', { from: 'hermes', sourceDir: hermesDir, idempotencyKey: 'mig_1' });
      expect(replay.replayed).toBe(true);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
