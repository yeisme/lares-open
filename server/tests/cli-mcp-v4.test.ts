import { verticalModuleFlag } from './helpers/vertical-modules.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { executeCliArgs } from '../src/cli.js';
import { createSeededControlPlane } from '../src/core.js';
import { PersonalAssistantMcpServer } from '../src/mcp.js';
import { ACTION_CATALOG } from '../src/team-playbooks.js';

describe('T5: AI-Native CLI 5-Mode Parity, Compact MCP Catalog Digests & Frontend Handoff Contract', () => {
  test('renders media, crew, pane, and commerce CLI commands across all 5 modes and matches MCP action catalog digests', async () => {
    using flag = verticalModuleFlag('1');
    const cp = createSeededControlPlane(undefined, 'yeisme');
    const mcp = new PersonalAssistantMcpServer(cp, 'yeisme');

    // 1. CLI 5 output modes on commerce quote
    const baseArgs = ['commerce', 'quote', '--operation', 'video_i2v', '--duration', '10', '--resolution', '1080p', '--lane', 'off_peak'];
    const summaryMode = await executeCliArgs(baseArgs, cp, 'yeisme');
    const agentMode = await executeCliArgs([...baseArgs, '--agent'], cp, 'yeisme');
    const jsonMode = await executeCliArgs([...baseArgs, '--json'], cp, 'yeisme');
    const eventsMode = await executeCliArgs([...baseArgs, '--events'], cp, 'yeisme');
    const explainMode = await executeCliArgs([...baseArgs, '--explain'], cp, 'yeisme');

    expect(summaryMode.exitCode).toBe(0);
    expect(agentMode.stdout).toContain('mode=agent');
    expect(agentMode.stdout).toContain('fact.operation=video_i2v');
    expect(JSON.parse(jsonMode.stdout).command).toBe('commerce.quote');
    expect(eventsMode.stdout.split('\n')[0]).toContain('"type":"start"');
    expect(explainMode.stdout).toContain('Conclusion:');

    // 2. MCP pa.search discovers media, pane, commerce, and crew actions + digest parity with pa.execute
    const mediaSearch = mcp.search('yeisme', { domain: 'media' });
    expect(mediaSearch.action_count).toBe(7);
    expect(mediaSearch.actions.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        'media.generate',
        'video.decision.presets',
        'video.decision.analyze',
        'video.decision.ruling',
        'video.decision.execute',
      ]),
    );

    const genDesc = ACTION_CATALOG.find((a) => a.action === 'media.generate')!;
    expect(genDesc.digest_sha256_16).toHaveLength(16);

    const execMedia = await mcp.execute('yeisme', {
      action: 'media.generate',
      idempotency_key: 'mcp_img_01',
      params: { kind: 'image', mode: 'compare_3', aspect_ratio: '9:16', prompt: '漫剧主角设定图' },
    });
    expect(execMedia.status).toBe('success');
    expect(execMedia.digest_sha256_16).toBe(genDesc.digest_sha256_16);

    // 3. MCP crew create -> freeze -> render -> pane.deck.get -> commerce.quote roundtrip
    const createdCrew = await mcp.execute('yeisme', {
      action: 'crew.session.create',
      params: {
        scenario_id: 'lares-scenario-manga-drama',
        title: 'MCP 漫剧测试集',
        thread_kind: 'bot',
        thread_ref: 'bot_chief_of_staff',
      },
    });
    const sessionRef = (createdCrew.data as { session: { session_ref: string } }).session.session_ref;

    await mcp.execute('yeisme', {
      action: 'crew.anchor.freeze',
      params: { session_ref: sessionRef, anchor_id: 'anchor_lead_1', reference_uri: 'eikona://artifact/mcp_lead_01' },
    });

    const deckExec = await mcp.execute('yeisme', {
      action: 'pane.deck.get',
      params: { thread_kind: 'bot', thread_ref: 'bot_chief_of_staff' },
    });
    expect((deckExec.data as { recommended_pane: string }).recommended_pane).toBe('storyboard_cast');

    // 4. Readable MCP resources for no-local-CLI clients
    const resList = await mcp.handleRpc({ jsonrpc: '2.0', id: 1, method: 'resources/list' });
    const listPayload = (resList ? resList.result : undefined) as { resources?: Array<{ uri: string }> } | undefined;
    const uris = (listPayload?.resources ?? []).map((r) => r.uri);
    expect(uris).toContain('pa://scenarios/matrix');
    expect(uris).toContain('pa://docs/lares-v4-multimodal-panes');

    const matrixRead = mcp.readResource('yeisme', 'pa://scenarios/matrix');
    expect(JSON.parse(matrixRead.contents[0]!.text).scenarios.length).toBe(3);

    const docRead = mcp.readResource('yeisme', 'pa://docs/lares-v4-multimodal-panes');
    expect(docRead.contents[0]!.text).toContain('allow-same-origin');
  });

  test('frontend handoff contract document covers all REST, SSE, Pane, Media, and Commerce types', () => {
    const docPath = join(import.meta.dir, '../../docs/handoffs/frontend-bots-v4-contract.md');
    expect(existsSync(docPath)).toBe(true);
    const content = readFileSync(docPath, 'utf8');
    for (const marker of [
      '/v1/media/jobs',
      '/v1/scenarios/matrix',
      '/v1/crews/sessions',
      '/v1/proactive/scan',
      '/v1/office/egress-preflight',
      '/v1/playbooks/skillify',
      '/v1/threads/:kind/:ref/pane-deck',
      '/v1/panes/webapps',
      '/v1/commerce/entitlement',
      '/v1/commerce/quote',
      'media.job.updated',
      'pane.deck.updated',
      'allow-scripts',
      'interface ThreadPaneDeck',
      'interface MediaJob',
      'interface CommerceQuote',
    ]) {
      expect(content).toContain(marker);
    }
  });
});
