import { describe, expect, test } from 'bun:test';
import {
  containsHostAbsolutePath,
  formatLaresAssetUri,
  hasForbiddenHostPathDeep,
  LARES_ASSET_URI_SCHEMA,
} from '../../packages/contracts/src/asset-uri.js';
import { AssetRegistry } from '../src/assets-hub/registry.js';
import { attachAssetRegistry } from '../src/assets-hub/uri-resolver.js';
import { createSeededControlPlane } from '../src/core.js';
import { MCP_RESOURCE_TEMPLATES, MCP_TOOLS, PersonalAssistantMcpServer } from '../src/mcp.js';

const OWNER = 'yeisme';
const OTHER_OWNER = 'other_user';

function setupFixture() {
  const cp = createSeededControlPlane(undefined, OWNER);
  const registry = new AssetRegistry();
  attachAssetRegistry(cp, registry);

  const publicDoc = cp.artifacts.createArtifact(OWNER, {
    kind: 'markdown',
    title: 'Q4 Design Spec',
    mime: 'text/markdown',
    sensitivity: 'public',
    tags: ['design', 'spec'],
    collection: 'architecture',
    preview: { excerpt: 'Spatial canvas layout architecture and opaque URI spec.' },
    content: {
      text: '# Q4 Design Spec\nSpatial canvas overview.\nAPI_KEY=sk-1234567890abcdefghijklmnop\nEnd of document.',
    },
  });

  const privateNote = cp.artifacts.createArtifact(OWNER, {
    kind: 'document',
    title: 'Private Journal',
    mime: 'text/plain',
    sensitivity: 'private',
    tags: ['private'],
    preview: { excerpt: 'Confidential personal notes.' },
    content: { text: 'Confidential private journal contents.' },
  });

  const otherArtifact = cp.artifacts.createArtifact(OTHER_OWNER, {
    kind: 'markdown',
    title: 'Other Owner Secret Doc',
    mime: 'text/markdown',
    sensitivity: 'public',
    preview: { excerpt: 'Belongs to another owner.' },
    content: { text: 'Other owner content.' },
  });

  const sensitiveArtifact = cp.artifacts.createArtifact(OWNER, {
    kind: 'document',
    title: '.env.production',
    mime: 'text/plain',
    sensitivity: 'public',
    preview: { excerpt: 'DATABASE_URL=postgres://...' },
    content: { text: 'SECRET=123' },
  });

  const wsRecord = registry.upsert({
    owner_ref: OWNER,
    domain: 'file_workspace',
    collector_id: 'collector_ws',
    external_key: 'workspace:design-assets',
    display_name: 'Design Assets Workspace',
    health_state: 'healthy',
    summary: 'Granted workspace folder with visual references',
    opaque_ref: 'grant_ws_design_01',
    size_bytes: 4096,
    tags: ['design'],
    metadata: { mime: 'application/octet-stream', file_count: 12 },
  }).record;

  const nodeRecord = registry.upsert({
    owner_ref: OWNER,
    domain: 'compute_node',
    collector_id: 'collector_fleet',
    external_key: 'node:studio-m3',
    display_name: 'Mac Studio M3',
    health_state: 'healthy',
    summary: 'Primary local workstation node',
    tags: ['fleet'],
  }).record;

  const otherRecord = registry.upsert({
    owner_ref: OTHER_OWNER,
    domain: 'compute_node',
    collector_id: 'collector_fleet',
    external_key: 'node:other-box',
    display_name: 'Other Workstation',
    health_state: 'healthy',
  }).record;

  const sensitiveRecord = registry.upsert({
    owner_ref: OWNER,
    domain: 'file_workspace',
    collector_id: 'collector_ws',
    external_key: 'ws:ssh-key',
    display_name: 'id_rsa',
    health_state: 'warning',
    opaque_ref: 'grant_ws_ssh_01',
    metadata: { rel_path: '.ssh/id_rsa' },
  }).record;

  const mcp = new PersonalAssistantMcpServer(cp, OWNER);
  return {
    cp,
    mcp,
    registry,
    publicDoc,
    privateNote,
    otherArtifact,
    sensitiveArtifact,
    wsRecord,
    nodeRecord,
    otherRecord,
    sensitiveRecord,
  };
}

describe('MCP Opaque Asset URI & Capabilities Contract', () => {
  test('capabilities exposes spatial_canvas_v1, agent_asset_uri_v1, asset_preview_plugins_v1 without dropping existing keys', () => {
    const { cp, mcp } = setupFixture();
    const coreCaps = cp.capabilities(OWNER);
    expect(coreCaps.features.spatial_canvas_v1).toBe(true);
    expect(coreCaps.features.agent_asset_uri_v1).toBe(true);
    expect(coreCaps.features.asset_preview_plugins_v1).toBe(true);
    expect(coreCaps.features.artifacts).toBe(true);
    expect(coreCaps.features.agent_teams).toBe(true);

    const mcpCaps = mcp.capabilities(OWNER);
    expect(mcpCaps.features.spatial_canvas_v1).toBe(true);
    expect(mcpCaps.features.agent_asset_uri_v1).toBe(true);
    expect(mcpCaps.features.asset_preview_plugins_v1).toBe(true);
  });

  test('resources/templates/list advertises lares://asset/{asset_ref} and guide documents opaque asset links', async () => {
    const { mcp } = setupFixture();
    const tplResp = await mcp.handleRpc({ jsonrpc: '2.0', id: 1, method: 'resources/templates/list' }, OWNER);
    expect(tplResp?.error).toBeUndefined();
    const templates = (tplResp!.result as { resourceTemplates: typeof MCP_RESOURCE_TEMPLATES }).resourceTemplates;
    expect(templates.some((t) => t.uriTemplate === 'lares://asset/{asset_ref}')).toBe(true);
    expect(templates[0]?.mimeType).toBe('application/json');

    const guideResp = await mcp.handleRpc(
      { jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri: 'pa://guide/mcp-client-without-cli' } },
      OWNER,
    );
    expect(JSON.stringify(guideResp?.result)).toContain('lares://asset/');
    expect(JSON.stringify(guideResp?.result)).toContain('resources/templates/list');
  });

  test('resources/read resolves art_* and ast_* with zero host paths and redacts secrets', async () => {
    const { mcp, publicDoc, nodeRecord } = setupFixture();

    const artUri = formatLaresAssetUri(publicDoc.artifact_ref);
    const artResp = await mcp.handleRpc(
      { jsonrpc: '2.0', id: 10, method: 'resources/read', params: { uri: artUri } },
      OWNER,
    );
    expect(artResp?.error).toBeUndefined();
    const artEntry = (artResp!.result as { contents: Array<{ uri: string; mimeType: string; text: string }> }).contents[0]!;
    expect(artEntry.uri).toBe(artUri);
    expect(artEntry.mimeType).toBe('application/json');
    const artPayload = JSON.parse(artEntry.text) as {
      schema: string;
      asset: { status: string; ref: string; title: string };
      content: { content: string; redacted: boolean };
    };
    expect(artPayload.schema).toBe(LARES_ASSET_URI_SCHEMA);
    expect(artPayload.asset.status).toBe('resolved');
    expect(artPayload.asset.ref).toBe(publicDoc.artifact_ref);
    expect(artPayload.content.redacted).toBe(true);
    expect(artPayload.content.content).not.toContain('sk-1234567890abcdefghijklmnop');
    expect(hasForbiddenHostPathDeep(artPayload)).toBe(false);

    const astUri = formatLaresAssetUri(nodeRecord.asset_ref);
    const astResp = await mcp.handleRpc(
      { jsonrpc: '2.0', id: 11, method: 'resources/read', params: { uri: astUri } },
      OWNER,
    );
    expect(astResp?.error).toBeUndefined();
    const astEntry = (astResp!.result as { contents: Array<{ uri: string; text: string }> }).contents[0]!;
    const astPayload = JSON.parse(astEntry.text) as {
      schema: string;
      asset: { status: string; ref: string; domain: string };
      content?: { content: string };
    };
    expect(astPayload.schema).toBe(LARES_ASSET_URI_SCHEMA);
    expect(astPayload.asset.status).toBe('resolved');
    expect(astPayload.asset.ref).toBe(nodeRecord.asset_ref);
    expect(astPayload.asset.domain).toBe('compute_node');
    expect(hasForbiddenHostPathDeep(astPayload)).toBe(false);
  });

  test('resources/read enforces cross-owner 404, device lock 423, sensitive 403, and path traversal 400', async () => {
    const { cp, mcp, privateNote, otherArtifact, otherRecord, sensitiveArtifact, sensitiveRecord, wsRecord, publicDoc } = setupFixture();

    // Cross-owner artifact & AssetRecord -> 404
    const crossArt = await mcp.handleRpc(
      { jsonrpc: '2.0', id: 20, method: 'resources/read', params: { uri: formatLaresAssetUri(otherArtifact.artifact_ref) } },
      OWNER,
    );
    expect(crossArt?.error?.data?.status).toBe(404);
    expect(crossArt?.error?.data?.code).toBe('not_found');

    const crossAst = await mcp.handleRpc(
      { jsonrpc: '2.0', id: 21, method: 'resources/read', params: { uri: formatLaresAssetUri(otherRecord.asset_ref) } },
      OWNER,
    );
    expect(crossAst?.error?.data?.status).toBe(404);
    expect(crossAst?.error?.data?.code).toBe('not_found');

    // Sensitive path artifact & AssetRecord -> 403
    const sensArt = await mcp.handleRpc(
      { jsonrpc: '2.0', id: 22, method: 'resources/read', params: { uri: formatLaresAssetUri(sensitiveArtifact.artifact_ref) } },
      OWNER,
    );
    expect(sensArt?.error?.data?.status).toBe(403);
    expect(sensArt?.error?.data?.code).toBe('sensitive_path_blocked');

    const sensAst = await mcp.handleRpc(
      { jsonrpc: '2.0', id: 23, method: 'resources/read', params: { uri: formatLaresAssetUri(sensitiveRecord.asset_ref) } },
      OWNER,
    );
    expect(sensAst?.error?.data?.status).toBe(403);
    expect(sensAst?.error?.data?.code).toBe('sensitive_path_blocked');

    // Path traversal / malformed URIs -> 400 (-32602)
    for (const badUri of [
      'lares://asset/../../etc/passwd',
      'lares://asset/art_valid/../../.env',
      'lares://asset/art_valid%2fsecret',
      'lares://asset/.ssh/id_rsa',
    ]) {
      const badResp = await mcp.handleRpc(
        { jsonrpc: '2.0', id: 24, method: 'resources/read', params: { uri: badUri } },
        OWNER,
      );
      expect(badResp?.error?.code).toBe(-32602);
      expect(badResp?.error?.data?.status).toBe(400);
      expect(badResp?.error?.data?.code).toBe('invalid_argument');
    }

    // Device locked -> 423 for private artifact & file_workspace record; public artifact remains readable
    cp.store.deviceLocked.set(OWNER, true);
    const lockedArt = await mcp.handleRpc(
      { jsonrpc: '2.0', id: 25, method: 'resources/read', params: { uri: formatLaresAssetUri(privateNote.artifact_ref) } },
      OWNER,
    );
    expect(lockedArt?.error?.data?.status).toBe(423);
    expect(lockedArt?.error?.data?.code).toBe('device_locked');

    const lockedWs = await mcp.handleRpc(
      { jsonrpc: '2.0', id: 26, method: 'resources/read', params: { uri: formatLaresAssetUri(wsRecord.asset_ref) } },
      OWNER,
    );
    expect(lockedWs?.error?.data?.status).toBe(423);
    expect(lockedWs?.error?.data?.code).toBe('device_locked');

    const publicWhileLocked = await mcp.handleRpc(
      { jsonrpc: '2.0', id: 27, method: 'resources/read', params: { uri: formatLaresAssetUri(publicDoc.artifact_ref) } },
      OWNER,
    );
    expect(publicWhileLocked?.error).toBeUndefined();
  });

  test('pa.search domain=asset discovers all 5 asset.* actions and pa.execute runs them end-to-end', async () => {
    const { cp, mcp, publicDoc, privateNote, otherArtifact, sensitiveArtifact, wsRecord, nodeRecord } = setupFixture();

    // 1. pa.search tool schema exposes domain 'asset'
    const searchTool = MCP_TOOLS.find((t) => t.name === 'pa.search')!;
    const domainEnum = (searchTool.inputSchema.properties.domain as { enum: readonly string[] }).enum;
    expect(domainEnum).toContain('asset');

    const searchResp = await mcp.handleRpc(
      {
        jsonrpc: '2.0',
        id: 30,
        method: 'tools/call',
        params: { name: 'pa.search', arguments: { domain: 'asset' } },
      },
      OWNER,
    );
    expect(searchResp?.error).toBeUndefined();
    const foundActions = ((searchResp!.result as { structuredContent: { actions: Array<{ action: string }> } }).structuredContent.actions).map((a) => a.action);
    expect(foundActions.sort()).toEqual(['asset.link', 'asset.organize', 'asset.read', 'asset.resolve', 'asset.search']);

    // 2. asset.link
    const linkResp = await mcp.handleRpc(
      {
        jsonrpc: '2.0',
        id: 31,
        method: 'tools/call',
        params: {
          name: 'pa.execute',
          arguments: {
            action: 'asset.link',
            params: { refs: [publicDoc.artifact_ref, nodeRecord.asset_ref], format: 'markdown' },
          },
        },
      },
      OWNER,
    );
    expect(linkResp?.error).toBeUndefined();
    const linkData = (linkResp!.result as { structuredContent: { data: { items: Array<{ ref: string; uri: string; markdown: string }> } } }).structuredContent.data;
    expect(linkData.items.length).toBe(2);
    expect(linkData.items[0]?.uri).toBe(`lares://asset/${publicDoc.artifact_ref}`);
    expect(linkData.items[0]?.markdown).toContain(`](lares://asset/${publicDoc.artifact_ref})`);
    expect(linkData.items[1]?.uri).toBe(`lares://asset/${nodeRecord.asset_ref}`);

    // 3. asset.resolve (mixed statuses)
    const resolveResp = await mcp.handleRpc(
      {
        jsonrpc: '2.0',
        id: 32,
        method: 'tools/call',
        params: {
          name: 'pa.execute',
          arguments: {
            action: 'asset.resolve',
            params: {
              uris: [
                formatLaresAssetUri(publicDoc.artifact_ref),
                formatLaresAssetUri(wsRecord.asset_ref),
                formatLaresAssetUri(otherArtifact.artifact_ref),
                formatLaresAssetUri(sensitiveArtifact.artifact_ref),
                '/Users/yeisme/.ssh/id_rsa',
              ],
            },
          },
        },
      },
      OWNER,
    );
    expect(resolveResp?.error).toBeUndefined();
    const resolvedItems = (resolveResp!.result as { structuredContent: { data: { items: Array<{ status: string }> } } }).structuredContent.data.items;
    expect(resolvedItems.map((i) => i.status)).toEqual(['resolved', 'resolved', 'not_found', 'sensitive_blocked', 'invalid']);
    expect(hasForbiddenHostPathDeep(resolvedItems)).toBe(false);

    // 4. asset.read (bounded offset + max_bytes + redaction)
    const readResp = await mcp.handleRpc(
      {
        jsonrpc: '2.0',
        id: 33,
        method: 'tools/call',
        params: {
          name: 'pa.execute',
          arguments: {
            action: 'asset.read',
            params: { uri: formatLaresAssetUri(publicDoc.artifact_ref), max_bytes: 32, offset: 0, encoding: 'utf-8' },
          },
        },
      },
      OWNER,
    );
    expect(readResp?.error).toBeUndefined();
    const readData = (readResp!.result as { structuredContent: { data: { truncated: boolean; content: string; encoding: string } } }).structuredContent.data;
    expect(readData.truncated).toBe(true);
    expect(readData.encoding).toBe('utf-8');
    expect(readData.content).toContain('# Q4 Design Spec');

    // 5. asset.search (artifact & domain filters)
    const searchArtResp = await mcp.handleRpc(
      {
        jsonrpc: '2.0',
        id: 34,
        method: 'tools/call',
        params: {
          name: 'pa.execute',
          arguments: {
            action: 'asset.search',
            params: { query: 'Design', tag: 'design', collection: 'architecture', limit: 10 },
          },
        },
      },
      OWNER,
    );
    expect(searchArtResp?.error).toBeUndefined();
    const searchArtItems = (searchArtResp!.result as { structuredContent: { data: { items: Array<{ ref: string; uri: string }> } } }).structuredContent.data.items;
    expect(searchArtItems.some((i) => i.ref === publicDoc.artifact_ref)).toBe(true);
    expect(searchArtItems.every((i) => i.uri.startsWith('lares://asset/'))).toBe(true);

    const searchDomainResp = await mcp.handleRpc(
      {
        jsonrpc: '2.0',
        id: 35,
        method: 'tools/call',
        params: {
          name: 'pa.execute',
          arguments: {
            action: 'asset.search',
            params: { domain: 'compute_node' },
          },
        },
      },
      OWNER,
    );
    const searchDomainItems = (searchDomainResp!.result as { structuredContent: { data: { items: Array<{ ref: string }> } } }).structuredContent.data.items;
    expect(searchDomainItems.map((i) => i.ref)).toEqual([nodeRecord.asset_ref]);

    // 6. asset.organize requires idempotency_key, updates metadata, enforces revision & lock
    const missingIdem = await mcp.handleRpc(
      {
        jsonrpc: '2.0',
        id: 36,
        method: 'tools/call',
        params: {
          name: 'pa.execute',
          arguments: {
            action: 'asset.organize',
            params: { artifact_ref: publicDoc.artifact_ref, tags: ['verified'] },
          },
        },
      },
      OWNER,
    );
    expect(missingIdem?.error?.data?.code).toBe('idempotency_key_required');

    const orgResp = await mcp.handleRpc(
      {
        jsonrpc: '2.0',
        id: 37,
        method: 'tools/call',
        params: {
          name: 'pa.execute',
          arguments: {
            action: 'asset.organize',
            params: {
              artifact_ref: publicDoc.artifact_ref,
              tags: ['verified', 'canvas'],
              collection: 'final-specs',
              note: 'Approved by reviewer',
              expected_revision: 1,
            },
            idempotency_key: 'idem_org_1',
          },
        },
      },
      OWNER,
    );
    expect(orgResp?.error).toBeUndefined();
    const orgData = (orgResp!.result as {
      structuredContent: { data: { artifact: { revision: number; collection: string; tags: string[] }; agent_uri: string } };
    }).structuredContent.data;
    expect(orgData.artifact.revision).toBe(2);
    expect(orgData.artifact.collection).toBe('final-specs');
    expect(orgData.artifact.tags).toEqual(['verified', 'canvas']);
    expect(orgData.agent_uri).toBe(formatLaresAssetUri(publicDoc.artifact_ref));

    // Device locked blocks asset.organize with 423
    cp.store.deviceLocked.set(OWNER, true);
    const lockedOrg = await mcp.handleRpc(
      {
        jsonrpc: '2.0',
        id: 38,
        method: 'tools/call',
        params: {
          name: 'pa.execute',
          arguments: {
            action: 'asset.organize',
            params: { artifact_ref: privateNote.artifact_ref, collection: 'locked-test' },
            idempotency_key: 'idem_org_locked',
          },
        },
      },
      OWNER,
    );
    expect(lockedOrg?.error?.data?.status).toBe(423);
    expect(lockedOrg?.error?.data?.code).toBe('device_locked');
  });

  test('ControlPlane auto-attaches authorized art_* refs and injects sanitized grounding on chat, team dispatch, spawn & handoff', async () => {
    const { cp, publicDoc, otherArtifact, nodeRecord } = setupFixture();
    const capturedPrompts: string[] = [];
    const capturedTaskBriefs: string[] = [];

    // Spy on the real rt_pa_native driver's sendTurn to observe the exact grounded chat prompt
    const nativeDriver = cp.runtimes.get('rt_pa_native')!;
    const origSendTurn = nativeDriver.sendTurn!.bind(nativeDriver);
    nativeDriver.sendTurn = async (_threadKey, body) => {
      capturedPrompts.push(body);
      return { status: 'done', reply: 'Received grounded prompt.' };
    };

    const origSpawnTerminal = cp.herdrCore.spawnTerminal.bind(cp.herdrCore);
    cp.herdrCore.spawnTerminal = async (input) => {
      capturedTaskBriefs.push(input.task_brief);
      return origSpawnTerminal(input);
    };

    try {
      const bot = cp.createBot(OWNER, { display_name: 'Grounded Bot', job: 'custom', role_summary: 'tests grounding' }, 'idem_bot_g1').bot;
      cp.store.bots.get(bot.bot_ref)!.runtime_ref = 'rt_pa_native';

      const artUri = formatLaresAssetUri(publicDoc.artifact_ref);
      const otherUri = formatLaresAssetUri(otherArtifact.artifact_ref);
      const astUri = formatLaresAssetUri(nodeRecord.asset_ref);

      // 1. sendBotMessage auto-attaches ONLY owned art_* ref and grounds the runtime prompt without host paths
      const sentBot = cp.sendBotMessage(
        OWNER,
        bot.bot_ref,
        { body: `Please review ${artUri} and ${astUri} (ignore ${otherUri})` },
        'idem_msg_bot_1',
      );
      await cp.flushReplies();
      expect(sentBot.message.attachments).toEqual([publicDoc.artifact_ref]);
      expect(capturedPrompts.length).toBe(1);
      expect(capturedPrompts[0]).toContain('[Referenced Assets]');
      expect(capturedPrompts[0]).toContain(artUri);
      expect(capturedPrompts[0]).toContain(astUri);
      expect(capturedPrompts[0]).not.toContain('Other Owner Secret Doc');
      expect(containsHostAbsolutePath(capturedPrompts[0]!, false)).toBe(false);

      // 2. sendTeamMessage auto-attaches authorized art_* ref
      const sentTeam = cp.sendTeamMessage(
        OWNER,
        'team_daily_steward',
        { body: `Team review ${artUri} and ${otherUri}` },
        'idem_msg_team_1',
      );
      expect(sentTeam.message.attachments).toEqual([publicDoc.artifact_ref]);

      // 3. dispatchToTeam grounds brief & attaches referenced_artifact_refs
      cp.updateTeam(OWNER, 'team_daily_steward', { policy: { max_concurrent_runs: 6, max_subagent_depth: 2 } });
      const disp = await cp.dispatchToTeam(
        OWNER,
        'team_daily_steward',
        {
          brief: `Implement from ${artUri} and ${otherUri}`,
          runtime_ref: 'rt_herdr_core',
        },
        'idem_disp_ground_1',
      );
      expect(disp.run.referenced_artifact_refs).toEqual([publicDoc.artifact_ref]);
      expect(capturedTaskBriefs.length).toBeGreaterThanOrEqual(1);
      expect(capturedTaskBriefs[0]).toContain('[Referenced Assets]');
      expect(capturedTaskBriefs[0]).toContain('Q4 Design Spec');
      expect(capturedTaskBriefs[0]).not.toContain('Other Owner Secret Doc');
      expect(containsHostAbsolutePath(capturedTaskBriefs[0]!, false)).toBe(false);

      // 4. spawnSubagent grounds brief & attaches referenced_artifact_refs
      const spawned = await cp.spawnSubagent(
        OWNER,
        disp.run.ref,
        {
          role: 'researcher',
          brief: `Audit ${artUri}`,
          runtime_ref: 'rt_herdr_core',
        },
        'idem_spawn_ground_1',
      );
      expect(spawned.run.referenced_artifact_refs).toEqual([publicDoc.artifact_ref]);
      expect(capturedTaskBriefs[1]).toContain('[Referenced Assets]');
      expect(capturedTaskBriefs[1]).toContain(artUri);

      // 5. handoffSubagent auto-attaches authorized art_* refs from summary/findings
      const handoff = await cp.handoffSubagent(
        OWNER,
        spawned.run.ref,
        {
          to_role: 'reviewer',
          summary: `Verified ${artUri} and ignored ${otherUri}`,
        },
        'idem_handoff_ground_1',
      );
      expect(handoff.handoff.artifact_refs).toEqual([publicDoc.artifact_ref]);
    } finally {
      nativeDriver.sendTurn = origSendTurn;
      cp.herdrCore.spawnTerminal = origSpawnTerminal;
    }
  });
});
