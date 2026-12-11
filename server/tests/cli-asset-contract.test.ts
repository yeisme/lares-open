import { describe, expect, test } from 'bun:test';
import { containsHostAbsolutePath, formatLaresAssetUri } from '../../packages/contracts/src/asset-uri.js';
import { AssetRegistry } from '../src/assets-hub/registry.js';
import { attachAssetRegistry } from '../src/assets-hub/uri-resolver.js';
import { executeCliArgs } from '../src/cli.js';
import { createSeededControlPlane } from '../src/core.js';

const OWNER = 'yeisme';
const OTHER_OWNER = 'someone_else';
const ANSI_ESCAPE = `${String.fromCharCode(27)}[`;

function assertCleanCliOutput(result: { stdout: string; stderr: string }) {
  expect(result.stderr).toBe('');
  expect(result.stdout.includes(ANSI_ESCAPE)).toBe(false);
  expect(result.stdout).not.toMatch(/\/Users\/|\/home\/|\/etc\/|[A-Za-z]:\\|file:\/\/|"host_path"|"rootPath"|"absolute_path"/);
  expect(containsHostAbsolutePath(result.stdout, false)).toBe(false);
}

function setupCliFixture() {
  const cp = createSeededControlPlane(undefined, OWNER);
  const registry = new AssetRegistry();
  attachAssetRegistry(cp, registry);

  const publicArt = cp.artifacts.createArtifact(OWNER, {
    kind: 'markdown',
    title: 'Sprint Brief',
    mime: 'text/markdown',
    sensitivity: 'public',
    tags: ['sprint', 'canvas'],
    collection: 'weekly',
    preview: { excerpt: 'Opaque URI CLI contract test brief.' },
    content: {
      text: '# Sprint Brief\nLine two with token=sk-9876543210abcdefghijklmnop\nLine three.',
    },
  });

  const privateArt = cp.artifacts.createArtifact(OWNER, {
    kind: 'document',
    title: 'Private Memo',
    mime: 'text/plain',
    sensitivity: 'private',
    preview: { excerpt: 'Private body excerpt.' },
    content: { text: 'Top secret private memo.' },
  });

  const otherArt = cp.artifacts.createArtifact(OTHER_OWNER, {
    kind: 'document',
    title: 'Foreign Artifact',
    mime: 'text/plain',
    sensitivity: 'public',
    content: { text: 'Not owned by caller.' },
  });

  const sensitiveArt = cp.artifacts.createArtifact(OWNER, {
    kind: 'document',
    title: '.env.local',
    mime: 'text/plain',
    sensitivity: 'public',
    content: { text: 'KEY=VALUE' },
  });

  const hubRecord = registry.upsert({
    owner_ref: OWNER,
    domain: 'compute_node',
    collector_id: 'collector_fleet',
    external_key: 'node:builder-01',
    display_name: 'Builder Node 01',
    health_state: 'healthy',
    summary: 'CI build workstation',
    tags: ['sprint'],
  }).record;

  return { cp, registry, publicArt, privateArt, otherArt, sensitiveArt, hubRecord };
}

describe('CLI AI-Native Output Contract for pa asset & --asset flag', () => {
  test('pa help advertises pa asset commands and --asset flag, and completion includes asset.* actions', async () => {
    const { cp } = setupCliFixture();
    const helpRes = await executeCliArgs(['help'], cp, OWNER);
    expect(helpRes.exitCode).toBe(0);
    assertCleanCliOutput(helpRes);
    expect(helpRes.stdout).toContain('pa asset link');
    expect(helpRes.stdout).toContain('pa asset search');
    expect(helpRes.stdout).toContain('organize <artifact_ref>');
    expect(helpRes.stdout).toContain('[--asset <lares://asset/...>]');

    const compRes = await executeCliArgs(['completion', 'asset.'], cp, OWNER);
    expect(compRes.exitCode).toBe(0);
    assertCleanCliOutput(compRes);
    const lines = compRes.stdout.trim().split('\n').sort();
    expect(lines).toEqual(['asset.link', 'asset.organize', 'asset.read', 'asset.resolve', 'asset.search']);
  });

  test('pa asset link|resolve|read|search|organize honor summary, --agent, --json, --events, --explain with zero host paths', async () => {
    const { cp, publicArt, hubRecord } = setupCliFixture();
    const artUri = formatLaresAssetUri(publicArt.artifact_ref);
    const astUri = formatLaresAssetUri(hubRecord.asset_ref);

    const cases: Array<{ name: string; baseArgs: string[]; expectedCommand: string }> = [
      {
        name: 'asset.link (multi-positional)',
        baseArgs: ['asset', 'link', publicArt.artifact_ref, hubRecord.asset_ref],
        expectedCommand: 'asset.link',
      },
      {
        name: 'asset.resolve (comma-separated)',
        baseArgs: ['asset', 'resolve', `${artUri},${astUri}`],
        expectedCommand: 'asset.resolve',
      },
      {
        name: 'asset.read',
        baseArgs: ['asset', 'read', artUri, '--max-bytes', '128'],
        expectedCommand: 'asset.read',
      },
      {
        name: 'asset.search',
        baseArgs: ['asset', 'search', '--query', 'Sprint'],
        expectedCommand: 'asset.search',
      },
      {
        name: 'asset.organize',
        baseArgs: [
          'asset',
          'organize',
          publicArt.artifact_ref,
          '--tags',
          'canvas,reviewed',
          '--collection',
          'curated',
          '--note',
          'Organized via CLI',
          '--idempotency-key',
          'idem_cli_org_1',
        ],
        expectedCommand: 'asset.organize',
      },
    ];

    for (const tc of cases) {
      // 1. Default summary mode (not raw JSON)
      const sum = await executeCliArgs([...tc.baseArgs], cp, OWNER);
      expect(sum.exitCode).toBe(0);
      assertCleanCliOutput(sum);
      expect(() => JSON.parse(sum.stdout)).toThrow();
      expect(sum.stdout).toMatch(/Next:|Recommended next step:/);

      // 2. --agent mode (stable key=value lines)
      const ag = await executeCliArgs([...tc.baseArgs, '--agent'], cp, OWNER);
      expect(ag.exitCode).toBe(0);
      assertCleanCliOutput(ag);
      expect(ag.stdout).toContain('spec_version=1.0');
      expect(ag.stdout).toContain('mode=agent');
      expect(ag.stdout).toContain(`command=${tc.expectedCommand}`);
      expect(ag.stdout).toContain('status=success');
      expect(ag.stdout).toContain('action.next=');

      // 3. --json mode (strict CliEnvelope JSON)
      const js = await executeCliArgs([...tc.baseArgs, '--json'], cp, OWNER);
      expect(js.exitCode).toBe(0);
      assertCleanCliOutput(js);
      const parsed = JSON.parse(js.stdout) as {
        spec_version: string;
        mode: string;
        command: string;
        status: string;
        data: Record<string, unknown>;
      };
      expect(parsed.spec_version).toBe('1.0');
      expect(parsed.mode).toBe('json');
      expect(parsed.command).toBe(tc.expectedCommand);
      expect(parsed.status).toBe('success');
      expect(parsed.data).toBeDefined();

      // 4. --events mode (NDJSON with monotonic seq, start -> end)
      const ev = await executeCliArgs([...tc.baseArgs, '--events'], cp, OWNER);
      expect(ev.exitCode).toBe(0);
      assertCleanCliOutput(ev);
      const events = ev.stdout.trim().split('\n').map((line) => JSON.parse(line) as { type: string; seq: number });
      expect(events[0]?.type).toBe('start');
      expect(events[events.length - 1]?.type).toBe('end');
      for (let i = 1; i < events.length; i++) {
        expect(events[i]!.seq).toBeGreaterThan(events[i - 1]!.seq);
      }

      // 5. --explain mode (English Conclusion / Evidence / Confidence / Recommended next step)
      const ex = await executeCliArgs([...tc.baseArgs, '--explain'], cp, OWNER);
      expect(ex.exitCode).toBe(0);
      assertCleanCliOutput(ex);
      expect(ex.stdout).toContain('Conclusion:');
      expect(ex.stdout).toContain('Evidence:');
      expect(ex.stdout).toContain('Confidence:');
      expect(ex.stdout).toContain('Recommended next step:');
    }

    // Verify secret redaction in pa asset read --json
    const readJsonRes = await executeCliArgs(['asset', 'read', artUri, '--json'], cp, OWNER);
    expect(readJsonRes.stdout).not.toContain('sk-9876543210abcdefghijklmnop');
  });

  test('pa asset error contracts: missing required arg returns exit 2, missing idempotency key & device lock return valid machine envelopes', async () => {
    const { cp, privateArt, publicArt } = setupCliFixture();

    const missingUri = await executeCliArgs(['asset', 'read', '--json'], cp, OWNER);
    expect(missingUri.exitCode).toBe(2);
    assertCleanCliOutput(missingUri);
    const missingJson = JSON.parse(missingUri.stdout) as { status: string; error: { code: string } };
    expect(missingJson.status).toBe('failed');
    expect(missingJson.error.code).toBe('missing_argument');

    const missingIdem = await executeCliArgs(['asset', 'organize', publicArt.artifact_ref, '--tags', 'x', '--json'], cp, OWNER);
    expect(missingIdem.exitCode).toBe(1);
    assertCleanCliOutput(missingIdem);
    expect(JSON.parse(missingIdem.stdout).error.code).toBe('idempotency_key_required');

    cp.store.deviceLocked.set(OWNER, true);
    const lockedRead = await executeCliArgs(['asset', 'read', formatLaresAssetUri(privateArt.artifact_ref), '--json'], cp, OWNER);
    expect(lockedRead.exitCode).toBe(1);
    assertCleanCliOutput(lockedRead);
    expect(JSON.parse(lockedRead.stdout).error.code).toBe('device_locked');
  });

  test('--asset flag on pa team dispatch, pa run spawn, and pa run handoff resolves assets and fails closed on unauthorized/invalid inputs', async () => {
    const { cp, publicArt, privateArt, otherArt, sensitiveArt, hubRecord } = setupCliFixture();
    cp.updateTeam(OWNER, 'team_daily_steward', { policy: { max_concurrent_runs: 6, max_subagent_depth: 2 } });

    const artUri = formatLaresAssetUri(publicArt.artifact_ref);
    const astUri = formatLaresAssetUri(hubRecord.asset_ref);

    // 1. pa team dispatch --asset
    const dispRes = await executeCliArgs(
      [
        'team',
        'dispatch',
        'team_daily_steward',
        '--brief',
        'Coordinate spatial review',
        '--asset',
        `${artUri},${astUri}`,
        '--runtime',
        'rt_herdr_core',
        '--idempotency-key',
        'idem_cli_disp_asset_1',
        '--json',
      ],
      cp,
      OWNER,
    );
    expect(dispRes.exitCode).toBe(0);
    assertCleanCliOutput(dispRes);
    const dispJson = JSON.parse(dispRes.stdout) as {
      facts: { asset_count: number; run_ref: string };
      evidence: string[];
      data: { run: { ref: string; referenced_artifact_refs?: string[] } };
    };
    expect(dispJson.facts.asset_count).toBe(2);
    expect(dispJson.evidence).toContain(artUri);
    expect(dispJson.evidence).toContain(astUri);
    expect(dispJson.data.run.referenced_artifact_refs).toEqual([publicArt.artifact_ref]);

    // 2. pa run spawn --asset
    const spawnRes = await executeCliArgs(
      [
        'run',
        'spawn',
        dispJson.facts.run_ref,
        '--role',
        'researcher',
        '--brief',
        'Inspect referenced asset',
        '--asset',
        artUri,
        '--idempotency-key',
        'idem_cli_spawn_asset_1',
        '--json',
      ],
      cp,
      OWNER,
    );
    expect(spawnRes.exitCode).toBe(0);
    assertCleanCliOutput(spawnRes);
    const spawnJson = JSON.parse(spawnRes.stdout) as {
      facts: { asset_count: number; run_ref: string };
      data: { run: { referenced_artifact_refs?: string[] } };
    };
    expect(spawnJson.facts.asset_count).toBe(1);
    expect(spawnJson.data.run.referenced_artifact_refs).toEqual([publicArt.artifact_ref]);

    // 3. pa run handoff --asset
    const hoRes = await executeCliArgs(
      [
        'run',
        'handoff',
        spawnJson.facts.run_ref,
        '--to-role',
        'reviewer',
        '--summary',
        'Completed inspection',
        '--asset',
        artUri,
        '--idempotency-key',
        'idem_cli_ho_asset_1',
        '--json',
      ],
      cp,
      OWNER,
    );
    expect(hoRes.exitCode).toBe(0);
    assertCleanCliOutput(hoRes);
    const hoJson = JSON.parse(hoRes.stdout) as {
      facts: { asset_count: number };
      evidence: string[];
      data: { handoff: { artifact_refs: string[] } };
    };
    expect(hoJson.facts.asset_count).toBe(1);
    expect(hoJson.evidence).toContain(artUri);
    expect(hoJson.data.handoff.artifact_refs).toEqual([publicArt.artifact_ref]);

    // 4. Fail-closed rejections on --asset (host path, cross-owner, sensitive, locked)
    const badHost = await executeCliArgs(
      ['team', 'dispatch', 'team_daily_steward', '--brief', 'Bad', '--asset', '/Users/yeisme/.env', '--idempotency-key', 'k_bad_1', '--json'],
      cp,
      OWNER,
    );
    expect(badHost.exitCode).toBe(1);
    assertCleanCliOutput(badHost);
    expect(JSON.parse(badHost.stdout).error.code).toBe('invalid_argument');

    const crossOwner = await executeCliArgs(
      ['team', 'dispatch', 'team_daily_steward', '--brief', 'Bad', '--asset', formatLaresAssetUri(otherArt.artifact_ref), '--idempotency-key', 'k_bad_2', '--json'],
      cp,
      OWNER,
    );
    expect(crossOwner.exitCode).toBe(1);
    assertCleanCliOutput(crossOwner);
    expect(JSON.parse(crossOwner.stdout).error.code).toBe('not_found');

    const sensitive = await executeCliArgs(
      ['team', 'dispatch', 'team_daily_steward', '--brief', 'Bad', '--asset', formatLaresAssetUri(sensitiveArt.artifact_ref), '--idempotency-key', 'k_bad_3', '--json'],
      cp,
      OWNER,
    );
    expect(sensitive.exitCode).toBe(1);
    assertCleanCliOutput(sensitive);
    expect(JSON.parse(sensitive.stdout).error.code).toBe('sensitive_path_blocked');

    cp.store.deviceLocked.set(OWNER, true);
    const locked = await executeCliArgs(
      ['team', 'dispatch', 'team_daily_steward', '--brief', 'Bad', '--asset', formatLaresAssetUri(privateArt.artifact_ref), '--idempotency-key', 'k_bad_4', '--json'],
      cp,
      OWNER,
    );
    expect(locked.exitCode).toBe(1);
    assertCleanCliOutput(locked);
    expect(JSON.parse(locked.stdout).error.code).toBe('device_locked');
  });
});
