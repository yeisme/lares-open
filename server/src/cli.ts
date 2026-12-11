#!/usr/bin/env bun
import { resolveExtensionFlagsFromEnv } from './extensions/capability-gate.js';
import { collaborationFor } from './teams/collaboration.js';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { ControlPlane, ControlPlaneApiError, createSeededControlPlane, type RunRole } from './core.js';
import { runOfficePluginCli } from './office-bridge.js';
import { runAuthCli } from './auth/cli.js';
import { PersonalAssistantMcpServer, availableMcpResources, MCP_TOOLS, type JsonRpcRequest } from './mcp.js';
import type { HerdrWaitMode } from './runtime/herdr-core.js';
import type { WorktreeMode } from './runtime/worktree.js';
import { socialHub } from './social/routes.js';
import { searchActionCatalog, type PlaybookRole } from './team-playbooks.js';
import { isGrowthAction } from './commerce/growth-action-defs.js';
import { isResearchAction } from './research/actions.js';
import { isDecisionAction } from './decisions/actions.js';
import { executeActionOnServer, handleCliMcpRpc, runDecisionCli, runResearchCli, runBridgedCliAction, runSwarmCli } from './cli-actions.js';
import { listLaresArchetypes, listLaresPacks } from './lares/index.js';
import { runOfflinePersonaEval } from './persona/eval/index.js';
import type { TriageTargetKind } from './triage.js';
import { commerceHub, type BillingMode, type CloudTier, type QuoteOperationKind } from './commerce/index.js';
import { mediaServiceFor } from './media/index.js';
import { paneServiceFor } from './panes/index.js';
import { evaluateSensitiveEgress, scenarioServiceFor, type ShotSlotKind } from './scenarios/index.js';
import { fleetFor } from './fleet/service.js';
import { assetUriResolverFor } from './assets-hub/uri-resolver.js';

export type CliOutputMode = 'summary' | 'agent' | 'json' | 'events' | 'explain';

export type CliEnvelope = {
  spec_version: '1.0';
  mode: CliOutputMode;
  command: string;
  status: 'success' | 'partial' | 'failed';
  summary?: string;
  facts?: Record<string, string | number | boolean>;
  actions?: { name: string; command: string }[];
  evidence?: string[];
  confidence?: number;
  risks?: string[];
  list_rows?: { id: string; columns: string[]; facts?: Record<string, string | number | boolean> }[];
  list_resource?: string;
  hidden_more_count?: number;
  excluded_count?: number;
  data?: Record<string, unknown>;
  error?: {
    code: string;
    message: string;
    suggestion?: string;
  };
};

export function renderCliEnvelope(envelope: CliEnvelope, showAll = false): string {
  const mode = envelope.mode;
  if (mode === 'json') {
    const {
      list_rows: _lr,
      list_resource: _lres,
      hidden_more_count: _hm,
      excluded_count: _ex,
      risks: _risks,
      ...clean
    } = envelope;
    return JSON.stringify(clean, null, 2);
  }
  if (mode === 'agent') {
    const lines: string[] = [
      `spec_version=${envelope.spec_version}`,
      `mode=agent`,
      `command=${envelope.command}`,
      `status=${envelope.status}`,
    ];
    if (envelope.error) {
      lines.push(`error.code=${envelope.error.code}`);
      lines.push(`error.message=${JSON.stringify(envelope.error.message)}`);
      if (envelope.error.suggestion) lines.push(`action.recover=${JSON.stringify(envelope.error.suggestion)}`);
      return lines.join('\n');
    }
    for (const [k, v] of Object.entries(envelope.facts ?? {})) {
      const str = String(v);
      lines.push(`fact.${k}=${str.includes(' ') ? JSON.stringify(str) : str}`);
    }
    if (envelope.list_rows && envelope.list_resource) {
      const resName = envelope.list_resource;
      lines.push(`fact.${resName}_count=${envelope.list_rows.length}`);
      lines.push(`fact.${resName}=${envelope.list_rows.map((r) => r.id).join(',')}`);
      envelope.list_rows.forEach((row, idx) => {
        lines.push(`fact.${resName}.${idx}.id=${row.id}`);
        for (const [rk, rv] of Object.entries(row.facts ?? {})) {
          const s = String(rv);
          lines.push(`fact.${resName}.${idx}.${rk}=${s.includes(' ') ? JSON.stringify(s) : s}`);
        }
      });
    }
    for (const act of envelope.actions ?? []) {
      lines.push(`action.${act.name}=${JSON.stringify(act.command)}`);
    }
    return lines.join('\n');
  }
  if (mode === 'events') {
    let seq = 1;
    const events: Record<string, unknown>[] = [
      { type: 'start', spec_version: '1.0', command: envelope.command, seq: seq++ },
    ];
    if (envelope.status === 'failed' && envelope.error) {
      events.push({
        type: 'error',
        code: envelope.error.code,
        message: envelope.error.message,
        ...(envelope.error.suggestion ? { suggestion: envelope.error.suggestion } : {}),
        seq: seq++,
      });
      return events.map((e) => JSON.stringify(e)).join('\n');
    }
    for (const [k, v] of Object.entries(envelope.facts ?? {})) {
      events.push({ type: 'fact', key: k, value: v, seq: seq++ });
    }
    for (const ev of envelope.evidence ?? []) {
      events.push({ type: 'evidence', ref: ev, seq: seq++ });
    }
    // run events --events：每条 run_event.v1 一行（只元数据）
    const runEvents = (envelope.data as { run_events?: Array<Record<string, unknown>> } | undefined)?.run_events;
    if (envelope.command === 'run.events' && Array.isArray(runEvents)) {
      for (const e of runEvents) events.push({ type: 'run_event', ...e, event_seq: e.seq, seq: seq++ });
    }
    for (const act of envelope.actions ?? []) {
      events.push({ type: 'action', name: act.name, value: act.command, seq: seq++ });
    }
    events.push({ type: 'end', status: envelope.status, seq: seq++ });
    return events.map((e) => JSON.stringify(e)).join('\n');
  }
  if (mode === 'explain') {
    if (envelope.status === 'failed' && envelope.error) {
      return [
        `Conclusion: Command ${envelope.command} failed (${envelope.error.code}: ${envelope.error.message}).`,
        `Evidence: none`,
        `Confidence: high`,
        `Recommended next step:`,
        envelope.error.suggestion ?? 'pa capabilities',
      ].join('\n');
    }
    const lines: string[] = [
      `Conclusion: ${envelope.summary ?? `Executed ${envelope.command} successfully.`}`,
      `Evidence: ${(envelope.evidence ?? []).length ? (envelope.evidence ?? []).join(', ') : 'control-plane canonical projection'}`,
      `Confidence: ${envelope.confidence ?? 0.95}`,
    ];
    if (envelope.risks?.length) {
      lines.push(`Risks: ${envelope.risks.join('; ')}`);
    }
    lines.push('Recommended next step:');
    lines.push(envelope.actions?.[0]?.command ?? 'pa capabilities');
    return lines.join('\n');
  }

  // Default `summary` mode
  if (envelope.status === 'failed' && envelope.error) {
    return [
      `Status: Failed (${envelope.error.code}) - ${envelope.error.message}`,
      '',
      'Recommended next step:',
      envelope.error.suggestion ?? 'pa capabilities',
    ].join('\n');
  }

  if (envelope.list_rows) {
    const limit = showAll ? envelope.list_rows.length : 20;
    const visible = envelope.list_rows.slice(0, limit);
    const hiddenMore = envelope.list_rows.length - visible.length;
    const lines: string[] = [];
    if (visible.length === 0) {
      lines.push(`No ${envelope.list_resource ?? 'items'} found.`);
    } else {
      for (const row of visible) {
        lines.push([row.id, ...row.columns].join('  '));
      }
    }
    if (hiddenMore > 0) {
      lines.push(`(${hiddenMore} more hidden — pass --all to view all rows)`);
    }
    if ((envelope.excluded_count ?? 0) > 0) {
      lines.push(`(${envelope.excluded_count} entries excluded by filter)`);
    }
    lines.push('');
    lines.push(`Next: ${envelope.actions?.[0]?.command ?? 'pa capabilities'}`);
    return lines.join('\n');
  }

  const lines: string[] = [`Status: ${envelope.summary ?? `${envelope.command} succeeded.`}`];
  const factEntries = Object.entries(envelope.facts ?? {});
  if (factEntries.length > 0) {
    lines.push('', 'Highlights:');
    for (const [k, v] of factEntries) {
      lines.push(`- ${k}: ${v}`);
    }
  }
  if (envelope.risks?.length) {
    lines.push('', 'Risks:');
    for (const r of envelope.risks) lines.push(`- ${r}`);
  }
  if (envelope.evidence?.length) {
    lines.push('', 'Evidence:');
    for (const ev of envelope.evidence) lines.push(`- ${ev}`);
  }
  lines.push('', 'Recommended next step:', envelope.actions?.[0]?.command ?? 'pa capabilities');
  return lines.join('\n');
}

function parseFlags(argv: string[]) {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx !== -1) {
        flags[arg.slice(2, eqIdx)] = arg.slice(eqIdx + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

function resolveMode(flags: Record<string, string | boolean>): CliOutputMode {
  if (flags.json) return 'json';
  if (flags.agent) return 'agent';
  if (flags.events) return 'events';
  if (flags.explain) return 'explain';
  return 'summary';
}

function resolveCliAssetFlag(
  cp: ControlPlane,
  owner: string,
  rawFlag: string | boolean | undefined,
): { uris: string[]; artifact_refs: string[] } {
  if (typeof rawFlag !== 'string' || !rawFlag.trim()) {
    return { uris: [], artifact_refs: [] };
  }
  const rawItems = rawFlag.split(',').map((s) => s.trim()).filter(Boolean);
  if (rawItems.length === 0) return { uris: [], artifact_refs: [] };
  const locked = cp.store.deviceLocked.get(owner) ?? false;
  const resolved = assetUriResolverFor(cp).resolveMany(owner, rawItems, locked);
  const uris: string[] = [];
  const artifact_refs: string[] = [];
  for (const item of resolved.items) {
    if (item.status === 'invalid') {
      throw new ControlPlaneApiError(
        400,
        item.error_code ?? 'invalid_argument',
        item.reason ?? `Invalid asset URI "${item.uri}".`,
        false,
        'pa asset search',
      );
    }
    if (item.status === 'locked') {
      throw new ControlPlaneApiError(
        423,
        'device_locked',
        item.reason ?? 'Device is locked; referenced asset is unavailable.',
        false,
        'unlock_device',
      );
    }
    if (item.status === 'sensitive_blocked') {
      throw new ControlPlaneApiError(
        403,
        'sensitive_path_blocked',
        item.reason ?? 'Referenced asset is blocked by the sensitive path denylist.',
      );
    }
    if (item.status === 'not_found') {
      throw new ControlPlaneApiError(
        404,
        'not_found',
        item.reason ?? `Referenced asset "${item.uri}" not found.`,
        false,
        'pa asset search',
      );
    }
    uris.push(item.uri);
    if (item.kind === 'artifact' && item.ref) {
      artifact_refs.push(item.ref);
    }
  }
  return { uris, artifact_refs };
}

function appendAssetUrisToText(text: string, uris: readonly string[]): string {
  const missing = uris.filter((uri) => !text.includes(uri));
  if (missing.length === 0) return text;
  return text.trim() ? `${text.trim()}\n${missing.join('\n')}` : missing.join('\n');
}

export async function executeCliArgs(
  argv: string[],
  control?: ControlPlane,
  defaultOwner = process.env.PA_OWNER_REF ?? 'yeisme',
): Promise<{ exitCode: number; stdout: string; stderr: string; envelope?: CliEnvelope }> {
  const { positionals, flags } = parseFlags(argv);
  const mode = resolveMode(flags);
  const showAll = Boolean(flags.all);
  const owner = typeof flags.owner === 'string' ? flags.owner : defaultOwner;

  const [group = 'help', sub = 'list', arg1, arg2] = positionals;
  const commandId = (positionals.length >= 2 ? `${group}.${sub}` : `system.${group}`).replace(/[^a-z0-9.]/gi, '').toLowerCase();

  if (group === 'help' || flags.help) {
    const helpText = [
      'Personal Assistant CLI (pa) - Agent Team, Herdr Core, Worktree & Triage Control Surface',
      '',
      'Usage:',
      '  pa capabilities [--json|--agent|--events|--explain]',
      '  pa team list | get <team_ref> | create --name <n> --lead <bot_ref> --idempotency-key <k>',
      '  pa team playbooks | dispatch <team_ref> --brief <b> [--asset <lares://asset/...>] [--runtime <rt>] [--playbook <id>] [--worktree <mode>] [--branch <br>] --idempotency-key <k>',
      '  pa team tree <run_ref>',
      '  pa license status|activate · pa pack trial <pack_id> · pa share create|list|revoke · pa roi · pa audit procurement-kit',
      '  pa research ingest|rank --urls <JSON> [--incognito] [--json|--agent]',
      '  pa watch list|create|check|toggle [watch_ref] [--params <JSON>]',
      '  pa venture preview|launch --matrix-ref <ref> --candidate-id <id> [--confirmed] [--idempotency-key <key>]',
      '  pa decision status | evaluate --input <text|@file> --questions <json|@file> [--idempotency-key <key>] [--json|--agent]',
      '  pa video presets | decide --source <json> [--preset-id <id>] | ruling <plan_ref> --rulings <json> [--if-match <version>] | execute <plan_ref> --target <target> --confirmed',
      '  pa swarm brief [--team <ref>] [--compact] [--json|--agent]',
      '  pa swarm view <team_ref> [--json|--agent]',
      '  pa swarm post <team_ref> --body <text> [--kind user|bot|system] [--wake-mentions] [--idempotency-key <key>] [--json|--agent]',
      '    Waking mentions requires an idempotency key. Reuse it for a retry.',
      '    Swarm uses the running Lares server (PA_BASE_URL, optional PA_DEPLOY_SESSION_TOKEN).',
      '  pa run list | get <run_ref> | spawn <parent_ref> --role <role> --brief <b> [--asset <lares://asset/...>] --idempotency-key <k>',
      '  pa todo dispatch <todo_ref> --idempotency-key <k>',
      '  pa run handoff <from_run_ref> --to-role <role> --summary <s> [--asset <lares://asset/...>] [--spawn-next] --idempotency-key <k>',
      '  pa run steer <run_ref> --message <m> --idempotency-key <k> | wait <run_ref> [--mode children_all] | reconcile <run_ref> | stop <run_ref>',
      '  pa run events <run_ref> [--kind <tool.started|usage.reported|observability.gap|…>]  # assistant.run_event.v1 (含子 Run)',
      '  pa runtime probe <runtime_ref> [--json]  # evidence-based capabilities, gateway wires, trust tier',
      '  pa brief submit <file|-> [--goal <goal_ref>] [--parent <run_ref>] [--team <team_ref>] | show <brf_ref> [--explain] | list  # assistant.brief.v1',
      '  pa gateway tokens  # 只读：模型网关 token_ref/scope/expires_at（不显示 token）',
      '  pa worktree list | acquire --branch <br> --idempotency-key <k> | release <wt_ref> | cleanup <wt_ref>',
      '  pa checkpoint list <run_ref> | create <run_ref> [--label <l>] --idempotency-key <k> | restore <chk_ref> --idempotency-key <k>',
      '  pa triage list [--needs-you] | settle <run|pane> <ref> | snooze <run|pane> <ref> [--minutes <m>]',
      '  pa approval list | preview <approval_ref> | decide <approval_ref> --decision <approved|denied> [--feedback <f>] [--digest <d> --revision <n>]',
      '  pa proposal list [--status <pending>] | create --json-body <json> [--idempotency-key <k>] | decide <prop_ref> --kind <accept|reject|request_revision> [--option <id>] [--reason <r>] --if-match <rev> --idempotency-key <k>',
      '  pa template list',
      '  pa plugin list | install --manifest <json> | enable <id> | disable <id> | kill <id> [--if-match <rev>]',
      '  pa social spaces | create --archetype <company|family|town> --name <n>',
      '  pa social memory <space_ref> [--admit --topic <t> --text <txt> [--contest]] [--resolve <fact_ref> --decision <keep|discard>] [--context-pack]',
      '  pa social verify --author <a> --reviewer <r> [--mission <m_ref>] [--group <g_ref>] [--round <n>] [--checks <citation,budget,consistency,taste>]',
      '  pa social watchers [<space_ref>] [--ingest --source <s> --summary <txt> --idempotency-key <k> [--watcher <w>] [--ceiling <0|1>]]',
      '  pa social copilot <space_ref> [--takeover --reason <r> [--url <u>] [--group <g>]] [--resume <takeover_ref>]',
      '  pa social federation <space_ref> [--issue-guest --group <g> --label <l> [--max-turns <n>]] [--revoke <pass_ref>]',
      '  pa auth status | devices | revoke <device_id> | pairing-code   (session mode; reads the server database, stop the server first)',
      '  pa migrate --from <hermes|openclaw> [--source-dir <dir>] [--dry-run] [--idempotency-key <k>]',
      '  pa mcp capabilities | search [--query <q>] [--domain <d>] | execute --action <a> [--params <json>] [--idempotency-key <k>] | serve',
      '  pa queue lanes | set-concurrency --bot-ref <b> --max-concurrent-runs <n> | pause|resume --bot-ref <b> | reorder|cancel --run-ref <r> --idempotency-key <k>',
      '  pa inbox list | read --all|--item-ids <ids> ; pa notice list | read ; pa steward bot <bot_ref> ; pa bot resident|archive|restore <bot_ref>',
      '  pa pane list|set|layout --thread-kind <bot|team> --thread-ref <r> ; pa workspace list|read ; pa stats rollup|swimlane|board --range 7d',
      '  pa skill asset list|get|tag|import|bind|unbind ; pa connector link list|set|remove   (generic: --params <json>, --<param-name> <v>, --idempotency-key <k>)',
      '  pa asset link <refs> [--format <uri|markdown>] | resolve <uris> | read <uri> [--max-bytes <n>] [--offset <n>] [--encoding <utf-8|base64>]',
      '  pa asset search [--query <q>] [--kind <k>] [--tag <t>] [--collection <c>] [--domain <d>] [--limit <n>] | organize <artifact_ref> [--tags <a,b>] [--collection <c>] [--note <n>] --idempotency-key <k>',
      '  pa completion [prefix]',
    ].join('\n');
    return { exitCode: 0, stdout: helpText, stderr: '' };
  }

  // Fast local tab completion (< 250ms budget, max 50 items, prefix-filtered)
  if (group === 'completion') {
    const cp = control ?? createSeededControlPlane(undefined, owner);
    const prefix = (positionals[1] ?? '').trim();
    const candidates = [
      ...collaborationFor(cp).listTeams(owner).map((t) => t.team_ref),
      ...[...cp.store.runs.values()].filter((r) => r.owner_ref === owner).map((r) => r.ref),
      ...cp.worktrees.listLeases(owner).map((w) => w.worktree_ref),
      ...cp.worktrees.recentCheckpoints(owner, 50).map((c) => c.checkpoint_ref),
      ...cp.listPlaybooks().map((p) => p.playbook_id),
      ...cp.listHerdrTemplates().map((t) => t.name),
      ...searchActionCatalog().map((a) => a.action),
    ]
      .filter((id) => !prefix || id.startsWith(prefix))
      .slice(0, 50);
    return { exitCode: 0, stdout: candidates.join('\n'), stderr: '' };
  }

  try {
    if (['research', 'watch', 'venture', 'share', 'license', 'roi'].includes(group ?? '') ||
        (group === 'pack' && positionals[1] === 'trial') || (group === 'audit' && positionals[1] === 'procurement-kit')) {
      const envelope = await runResearchCli(control && new PersonalAssistantMcpServer(control, owner), owner, mode, positionals, flags);
      return { exitCode: 0, stdout: renderCliEnvelope(envelope, showAll), stderr: '', envelope };
    }
    if (group === 'decision' || group === 'video') {
      const envelope = await runDecisionCli(control && new PersonalAssistantMcpServer(control, owner), owner, mode, positionals, flags);
      return { exitCode: 0, stdout: renderCliEnvelope(envelope, showAll), stderr: '', envelope };
    }
    if (group === 'swarm') {
      const envelope = await runSwarmCli(control && new PersonalAssistantMcpServer(control, owner), owner, mode, positionals, flags);
      return { exitCode: 0, stdout: renderCliEnvelope(envelope, showAll), stderr: '', envelope };
    }
    const cp = control ?? createSeededControlPlane(undefined, owner);
    const mcp = new PersonalAssistantMcpServer(cp, owner);
    let envelope: CliEnvelope;
    const bridged = await runBridgedCliAction(mcp, owner, mode, positionals, flags);

    if (bridged) {
      envelope = bridged;
    } else if (group === 'capabilities' || group === 'doctor') {
      const caps = mcp.capabilities(owner);
      envelope = {
        spec_version: '1.0',
        mode,
        command: `system.${group}`,
        status: 'success',
        summary: `Control plane ready (${caps.runtime.persistence}, max_subagent_depth=${caps.limits.max_subagent_depth}).`,
        facts: {
          contract_version: caps.contract_version,
          persistence: caps.runtime.persistence,
          herdr_core: caps.features.herdr_core,
          worktrees: caps.features.worktrees,
          checkpoints: caps.features.checkpoints,
          attention_triage: caps.features.attention_triage,
          max_subagent_depth: caps.limits.max_subagent_depth,
          max_concurrent_worktrees: caps.limits.max_concurrent_worktrees,
        },
        evidence: [`capabilities:${caps.contract_version}`],
        confidence: 0.98,
        actions: [{ name: 'next', command: 'pa team list' }],
        data: caps,
      };
    } else if (group === 'team') {
      if (sub === 'list') {
        const teams = collaborationFor(cp).listTeams(owner);
        const firstId = teams[0]?.team_ref ?? 'team_daily_steward';
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'team.list',
          status: 'success',
          summary: `Listed ${teams.length} agent team(s).`,
          list_resource: 'teams',
          list_rows: teams.map((t) => ({
            id: t.team_ref,
            columns: [
              `state=${t.state}`,
              `lead=${t.lead_bot_ref}`,
              `members=${t.members.length}`,
              `active_runs=${t.usage.active_runs}/${t.policy.max_concurrent_runs}`,
              `budget=${t.usage.budget_used}/${t.policy.budget_units}`,
            ],
            facts: {
              state: t.state,
              lead_bot_ref: t.lead_bot_ref,
              member_count: t.members.length,
              active_runs: t.usage.active_runs,
              budget_used: t.usage.budget_used,
            },
          })),
          actions: [{ name: 'next', command: `pa team get ${firstId}` }],
          data: { teams },
        };
      } else if (sub === 'get') {
        if (!arg1) {
          throw new ControlPlaneApiError(400, 'missing_argument', 'Missing team_ref.', false, 'pa team list');
        }
        const team = collaborationFor(cp).getTeam(owner, arg1);
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'team.get',
          status: 'success',
          summary: `Team ${team.team_ref} (${team.display_name}) is ${team.state} with ${team.usage.active_runs} active run(s).`,
          facts: {
            team_ref: team.team_ref,
            state: team.state,
            lead_bot_ref: team.lead_bot_ref,
            member_count: team.members.length,
            active_runs: team.usage.active_runs,
            budget_used: team.usage.budget_used,
            budget_units: team.policy.budget_units,
            max_subagent_depth: team.policy.max_subagent_depth ?? 2,
          },
          evidence: [team.team_ref],
          actions: [
            {
              name: 'next',
              command: `pa team dispatch ${team.team_ref} --brief "Coordinate feature slice" --runtime rt_herdr_core --idempotency-key idem_1`,
            },
          ],
          data: { team },
        };
      } else if (sub === 'create') {
        const name = typeof flags.name === 'string' ? flags.name : '';
        const lead = typeof flags.lead === 'string' ? flags.lead : '';
        const idem = typeof flags['idempotency-key'] === 'string' ? flags['idempotency-key'] : undefined;
        if (!idem) {
          throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Pass --idempotency-key <key>.', false, 'pa team list');
        }
        const team = cp.createTeam(
          owner,
          {
            display_name: name,
            purpose: typeof flags.purpose === 'string' ? flags.purpose : undefined,
            lead_bot_ref: lead,
          },
          idem,
        );
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'team.create',
          status: 'success',
          summary: `Created Agent Team ${team.team_ref} (${team.display_name}).`,
          facts: {
            team_ref: team.team_ref,
            lead_bot_ref: team.lead_bot_ref,
            state: team.state,
          },
          evidence: [team.team_ref],
          actions: [{ name: 'next', command: `pa team get ${team.team_ref}` }],
          data: { team },
        };
      } else if (sub === 'playbooks') {
        const playbooks = cp.listPlaybooks();
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'playbook.list',
          status: 'success',
          summary: `Listed ${playbooks.length} Agent Team collaboration playbook(s).`,
          list_resource: 'playbooks',
          list_rows: playbooks.map((p) => ({
            id: p.playbook_id,
            columns: [`stages=${p.stages.length}`, `max_depth=${p.recommended_max_depth}`, p.name],
            facts: {
              stage_count: p.stages.length,
              recommended_max_depth: p.recommended_max_depth,
            },
          })),
          actions: [
            {
              name: 'next',
              command: `pa team dispatch team_daily_steward --playbook ${playbooks[0]!.playbook_id} --brief "Execute playbook" --idempotency-key idem_pb_1`,
            },
          ],
          data: { playbooks },
        };
      } else if (sub === 'dispatch') {
        if (!arg1) {
          throw new ControlPlaneApiError(400, 'missing_argument', 'Missing team_ref.', false, 'pa team list');
        }
        const assetCtx = resolveCliAssetFlag(cp, owner, flags.asset);
        const rawBrief = typeof flags.brief === 'string' ? flags.brief : '';
        const brief = appendAssetUrisToText(rawBrief, assetCtx.uris);
        const idem = typeof flags['idempotency-key'] === 'string' ? flags['idempotency-key'] : undefined;
        const result = await cp.dispatchToTeam(
          owner,
          arg1,
          {
            brief,
            goal_ref: typeof flags.goal === 'string' ? flags.goal : undefined,
            runtime_ref: typeof flags.runtime === 'string' ? flags.runtime : undefined,
            template_name: typeof flags.template === 'string' ? flags.template : undefined,
            playbook_id: typeof flags.playbook === 'string' ? flags.playbook : undefined,
            worktree_mode: (typeof flags.worktree === 'string' ? flags.worktree : undefined) as WorktreeMode | undefined,
            branch: typeof flags.branch === 'string' ? flags.branch : undefined,
            ...(assetCtx.artifact_refs.length ? { artifact_refs: assetCtx.artifact_refs } : {}),
          },
          idem,
        );
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'team.dispatch',
          status: 'success',
          summary: `Dispatched lead run ${result.run.ref} (${result.run.status}) to team ${arg1}.`,
          facts: {
            run_ref: result.run.ref,
            team_ref: arg1,
            status: result.run.status,
            admission_status: result.admission_status,
            queue_state: result.queue_state,
            accepted_at: result.accepted_at,
            receipt_ref: result.receipt_ref,
            poll_url: result.poll_url,
            events_url: result.events_url,
            retry_after_ms: result.retry_after_ms,
            replayed: result.replayed,
            ...(assetCtx.uris.length ? { asset_count: assetCtx.uris.length } : {}),
            ...(result.run.herdr_terminal_id ? { herdr_terminal_id: result.run.herdr_terminal_id } : {}),
            ...(result.run.worktree_ref ? { worktree_ref: result.run.worktree_ref } : {}),
            ...(result.run.playbook_id ? { playbook_id: result.run.playbook_id } : {}),
          },
          risks: ['Lead run completion never auto-completes the canonical Goal; explicit CompletionEvidence is required.'],
          evidence: [result.run.ref, ...(result.run.worktree_ref ? [result.run.worktree_ref] : []), ...assetCtx.uris],
          actions: [{ name: 'next', command: `pa team tree ${result.run.ref}` }],
          data: result,
        };
      } else if (sub === 'tree') {
        if (!arg1) {
          throw new ControlPlaneApiError(400, 'missing_argument', 'Missing run_ref.', false, 'pa run list');
        }
        const tree = cp.getRunTree(owner, arg1);
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'team.tree',
          status: 'success',
          summary: `Run tree ${tree.root_run_ref} has ${tree.stats.total_nodes} node(s), synthesis_state=${tree.synthesis_state}.`,
          facts: {
            root_run_ref: tree.root_run_ref,
            synthesis_state: tree.synthesis_state,
            total_nodes: tree.stats.total_nodes,
            running_nodes: tree.stats.running_nodes,
            completed_nodes: tree.stats.completed_nodes,
            waiting_approval_nodes: tree.stats.waiting_approval_nodes,
            unknown_nodes: tree.stats.unknown_nodes,
            checkpoint_count: tree.stats.checkpoint_count,
            handoff_count: tree.stats.handoff_count,
          },
          evidence: [tree.root_run_ref],
          actions: [
            {
              name: 'next',
              command:
                tree.synthesis_state === 'unknown_requires_reconcile'
                  ? `pa run reconcile ${tree.root_run_ref}`
                  : `pa run wait ${tree.root_run_ref} --mode children_all`,
            },
          ],
          data: { ...tree },
        };
      } else {
        throw new ControlPlaneApiError(400, 'unknown_command', `Unknown team subcommand "${sub}".`, false, 'pa help');
      }
    } else if (group === 'run') {
      if (sub === 'list') {
        const runs = [...cp.store.runs.values()].filter((r) => r.owner_ref === owner).map((r) => cp.projectRun(r));
        const firstId = runs[0]?.ref ?? 'run_team_lead_04';
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'run.list',
          status: 'success',
          summary: `Listed ${runs.length} run(s).`,
          list_resource: 'runs',
          list_rows: runs.map((r) => ({
            id: r.ref,
            columns: [
              `role=${r.role}`,
              `status=${r.status}`,
              `depth=${r.depth ?? 0}`,
              ...(r.herdr_terminal_id ? [`hc=${r.herdr_terminal_id}`] : []),
              ...(r.worktree_ref ? [`wt=${r.worktree_ref}`] : []),
            ],
            facts: {
              role: r.role,
              status: r.status,
              depth: r.depth ?? 0,
              needs_you: Boolean(r.attention?.needs_you),
            },
          })),
          actions: [{ name: 'next', command: `pa team tree ${firstId}` }],
          data: { runs },
        };
      } else if (sub === 'get') {
        if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing run_ref.', false, 'pa run list');
        const raw = cp.store.runs.get(arg1);
        if (!raw || raw.owner_ref !== owner) {
          throw new ControlPlaneApiError(404, 'unknown_run', `Run "${arg1}" not found.`, false, 'pa run list');
        }
        const run = cp.projectRun(raw);
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'run.get',
          status: 'success',
          summary: `Run ${run.ref} (${run.role}) is ${run.status} at turn ${run.turn_seq ?? 1}.`,
          facts: {
            run_ref: run.ref,
            role: run.role,
            status: run.status,
            depth: run.depth ?? 0,
            turn_seq: run.turn_seq ?? 1,
            needs_you: Boolean(run.attention?.needs_you),
            ...(run.herdr_terminal_id ? { herdr_terminal_id: run.herdr_terminal_id } : {}),
            ...(run.worktree_ref ? { worktree_ref: run.worktree_ref } : {}),
          },
          evidence: [run.ref],
          actions: [{ name: 'next', command: `pa team tree ${run.ref}` }],
          data: { run },
        };
      } else if (sub === 'events') {
        if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing run_ref.', false, 'pa run list');
        const views = cp.listRunEventViews(owner, arg1);
        if (!views) throw new ControlPlaneApiError(404, 'unknown_run', `Run "${arg1}" not found.`, false, 'pa run list');
        const kind = typeof flags.kind === 'string' ? flags.kind : undefined;
        const runEvents = kind ? views.run_events.filter((e) => e.kind === kind) : views.run_events;
        const gaps = runEvents.filter((e) => e.kind === 'observability.gap' && !e.gap?.to).length;
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'run.events',
          status: 'success',
          summary: `Run ${arg1} has ${runEvents.length} run_event.v1 event(s) across ${views.family.length} run(s)${gaps ? `, ${gaps} open observability gap(s)` : ''}.`,
          facts: { run_ref: arg1, family_size: views.family.length, event_count: runEvents.length, open_gaps: gaps },
          risks: gaps ? ['Herdr observability gap is open: the Run status is unchanged, events in the gap may be backfilled from transcript.'] : [],
          evidence: [arg1, ...runEvents.flatMap((e) => (e.evidence_ref ? [e.evidence_ref] : [])).slice(0, 10)],
          actions: [{ name: 'next', command: `pa team tree ${arg1}` }],
          data: { schema: 'assistant.run_event.v1', ...views, run_events: runEvents },
        };
      } else if (sub === 'spawn') {
        if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing parent_run_ref.', false, 'pa run list');
        const assetCtx = resolveCliAssetFlag(cp, owner, flags.asset);
        const rawBrief = typeof flags.brief === 'string' ? flags.brief : 'Subagent task';
        const brief = appendAssetUrisToText(rawBrief, assetCtx.uris);
        const idem = typeof flags['idempotency-key'] === 'string' ? flags['idempotency-key'] : undefined;
        const res = await cp.spawnSubagent(
          owner,
          arg1,
          {
            brief,
            role: (typeof flags.role === 'string' ? flags.role : 'researcher') as RunRole,
            template_name: typeof flags.template === 'string' ? flags.template : undefined,
            worktree_mode: (typeof flags.worktree === 'string' ? flags.worktree : undefined) as WorktreeMode | undefined,
            branch: typeof flags.branch === 'string' ? flags.branch : undefined,
            ...(assetCtx.artifact_refs.length ? { artifact_refs: assetCtx.artifact_refs } : {}),
          },
          idem,
        );
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'subagent.spawn',
          status: 'success',
          summary: `Spawned ${res.run.role} subagent ${res.run.ref} (depth=${res.run.depth ?? 1}) under ${arg1}.`,
          facts: {
            run_ref: res.run.ref,
            parent_run_ref: arg1,
            role: res.run.role,
            depth: res.run.depth ?? 1,
            status: res.run.status,
            admission_status: res.admission_status,
            queue_state: res.queue_state,
            accepted_at: res.accepted_at,
            receipt_ref: res.receipt_ref,
            poll_url: res.poll_url,
            events_url: res.events_url,
            retry_after_ms: res.retry_after_ms,
            replayed: res.replayed,
            ...(assetCtx.uris.length ? { asset_count: assetCtx.uris.length } : {}),
            ...(res.run.herdr_terminal_id ? { herdr_terminal_id: res.run.herdr_terminal_id } : {}),
            ...(res.run.worktree_ref ? { worktree_ref: res.run.worktree_ref } : {}),
          },
          evidence: [res.run.ref, arg1, ...assetCtx.uris],
          actions: [{ name: 'next', command: `pa team tree ${arg1}` }],
          data: res,
        };
      } else if (sub === 'handoff') {
        if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing from_run_ref.', false, 'pa run list');
        const assetCtx = resolveCliAssetFlag(cp, owner, flags.asset);
        const rawSummary = typeof flags.summary === 'string' ? flags.summary : '';
        const summary = appendAssetUrisToText(rawSummary, assetCtx.uris);
        const rawNextBrief = typeof flags['next-brief'] === 'string' ? flags['next-brief'] : undefined;
        const nextBrief = rawNextBrief !== undefined ? appendAssetUrisToText(rawNextBrief, assetCtx.uris) : undefined;
        const idem = typeof flags['idempotency-key'] === 'string' ? flags['idempotency-key'] : undefined;
        const res = await cp.handoffSubagent(
          owner,
          arg1,
          {
            to_role: (typeof flags['to-role'] === 'string' ? flags['to-role'] : 'reviewer') as PlaybookRole,
            stage_id: typeof flags.stage === 'string' ? flags.stage : undefined,
            summary,
            ...(assetCtx.artifact_refs.length ? { artifact_refs: assetCtx.artifact_refs } : {}),
            spawn_next: Boolean(flags['spawn-next']),
            next_brief: nextBrief,
            next_worktree_mode: (typeof flags.worktree === 'string' ? flags.worktree : undefined) as WorktreeMode | undefined,
            next_branch: typeof flags.branch === 'string' ? flags.branch : undefined,
          },
          idem,
        );
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'subagent.handoff',
          status: 'success',
          summary: `Recorded handoff ${res.handoff.handoff_ref} (${res.handoff.from_role} -> ${res.handoff.to_role})${res.spawned_run ? ` and spawned ${res.spawned_run.ref}` : ''}.`,
          facts: {
            handoff_ref: res.handoff.handoff_ref,
            from_run_ref: res.handoff.from_run_ref,
            to_role: res.handoff.to_role,
            replayed: res.replayed,
            ...(assetCtx.uris.length ? { asset_count: assetCtx.uris.length } : {}),
            ...(res.spawned_run ? { spawned_run_ref: res.spawned_run.ref } : {}),
          },
          evidence: [res.handoff.handoff_ref, ...(res.spawned_run ? [res.spawned_run.ref] : []), ...assetCtx.uris],
          actions: [{ name: 'next', command: `pa team tree ${res.handoff.root_run_ref}` }],
          data: res,
        };
      } else if (sub === 'steer') {
        if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing run_ref.', false, 'pa run list');
        const idem = typeof flags['idempotency-key'] === 'string' ? flags['idempotency-key'] : undefined;
        const msg = typeof flags.message === 'string' ? flags.message : '';
        const res = await cp.steerRun(owner, arg1, { message: msg }, idem);
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'run.steer',
          status: 'success',
          summary: `Steered run ${arg1} (turn_seq=${res.run.turn_seq ?? 1}).`,
          facts: {
            run_ref: arg1,
            turn_seq: res.run.turn_seq ?? 1,
            status: res.run.status,
            replayed: res.replayed,
          },
          evidence: [arg1],
          actions: [{ name: 'next', command: `pa run wait ${arg1}` }],
          data: res,
        };
      } else if (sub === 'wait') {
        if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing run_ref.', false, 'pa run list');
        const waitMode = (typeof flags.mode === 'string' ? flags.mode : 'self') as HerdrWaitMode;
        const res = await cp.waitRun(owner, arg1, { mode: waitMode });
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'run.wait',
          status: 'success',
          summary: res.summary,
          facts: {
            run_ref: res.run_ref,
            wait_mode: res.mode,
            settled: res.settled,
            status: res.status,
            child_count: res.children.length,
          },
          evidence: [res.run_ref],
          actions: [{ name: 'next', command: `pa team tree ${res.run_ref}` }],
          data: res,
        };
      } else if (sub === 'reconcile') {
        if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing run_ref.', false, 'pa run list');
        const run = await cp.reconcile(owner, arg1);
        if (!run) throw new ControlPlaneApiError(404, 'unknown_run', `Run "${arg1}" not found.`, false, 'pa run list');
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'run.reconcile',
          status: 'success',
          summary: `Reconciled run ${run.ref} -> status=${run.status}.`,
          facts: {
            run_ref: run.ref,
            status: run.status,
            outcome: run.reconcile_outcome ?? 'confirmed_succeeded',
          },
          evidence: [run.ref],
          actions: [{ name: 'next', command: `pa run get ${run.ref}` }],
          data: { run },
        };
      } else if (sub === 'stop') {
        if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing run_ref.', false, 'pa run list');
        const run = await cp.stopRun(owner, arg1);
        if (!run) throw new ControlPlaneApiError(404, 'unknown_run', `Run "${arg1}" not found.`, false, 'pa run list');
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'run.stop',
          status: 'success',
          summary: `Stopped run ${run.ref} (${run.status}).`,
          facts: { run_ref: run.ref, status: run.status },
          evidence: [run.ref],
          actions: [{ name: 'next', command: 'pa run list' }],
          data: { run },
        };
      } else {
        throw new ControlPlaneApiError(400, 'unknown_command', `Unknown run subcommand "${sub}".`, false, 'pa help');
      }
    } else if (group === 'todo') {
      if (sub !== 'dispatch' || !arg1) {
        throw new ControlPlaneApiError(400, 'missing_argument', 'Usage: pa todo dispatch <todo_ref> --idempotency-key <k>.', false, 'pa todo dispatch <todo_ref> --idempotency-key <k>');
      }
      const idem = typeof flags['idempotency-key'] === 'string' ? flags['idempotency-key'] : undefined;
      const result = await cp.todos.dispatch(owner, arg1, idem);
      envelope = {
        spec_version: '1.0',
        mode,
        command: 'todo.dispatch',
        status: 'success',
        summary: `Dispatched todo ${arg1} as run ${result.run_ref} (${result.admission_status}).`,
        facts: {
          todo_ref: arg1,
          run_ref: result.run_ref,
          admission_status: result.admission_status,
          queue_state: result.queue_state,
          accepted_at: result.accepted_at,
          receipt_ref: result.receipt_ref,
          poll_url: result.poll_url,
          events_url: result.events_url,
          retry_after_ms: result.retry_after_ms,
          replayed: result.replayed,
        },
        evidence: [result.run_ref, result.receipt_ref],
        actions: [{ name: 'next', command: `pa run wait ${result.run_ref}` }],
        data: result,
      };
    } else if (group === 'brief') {
      type BriefView = ReturnType<ControlPlane['getBrief']>;
      const briefEnvelope = (command: string, b: BriefView): CliEnvelope => ({
        spec_version: '1.0',
        mode,
        command,
        status: 'success',
        summary: b.explain.join(' | '),
        facts: { brief_ref: b.brief_ref, state: b.state, revision: b.revision, digest_sha256: b.digest_sha256, checks: b.checks.length, red_rounds: b.red_rounds, needs_you: b.needs_you },
        ...(b.last_error ? { risks: [`${b.last_error.code}: ${b.last_error.message}`] } : {}),
        evidence: [b.brief_ref, ...(b.run_ref ? [b.run_ref] : []), ...(b.worktree_ref ? [b.worktree_ref] : []), ...b.receipts.slice(-1).map((r) => r.receipt_ref)],
        actions: [
          ...(b.dispatch?.state === 'pending' ? [{ name: 'approve', command: `pa approval decide ${b.dispatch.approval_ref} --decision approved --digest ${b.dispatch.payload_digest}` }] : []),
          ...(b.merge?.state === 'pending' ? [{ name: 'merge', command: `pa approval decide ${b.merge.approval_ref} --decision approved --digest ${b.merge.payload_digest} --revision ${b.merge.intent_revision}` }] : []),
          { name: 'show', command: `pa brief show ${b.brief_ref} --explain` },
        ],
        data: b,
      });
      if (sub === 'submit') {
        if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'pa brief submit needs a markdown file path or "-" for stdin.', false, 'pa brief submit brief.md');
        const markdown = arg1 === '-' ? await Bun.stdin.text() : readFileSync(arg1, 'utf8');
        const b = cp.submitBrief(owner, {
          markdown,
          ...(typeof flags.goal === 'string' ? { goal_ref: flags.goal } : {}),
          ...(typeof flags.parent === 'string' ? { parent_run_ref: flags.parent } : {}),
          ...(typeof flags.team === 'string' ? { team_ref: flags.team } : {}),
        });
        await cp.briefs.settle();
        envelope = briefEnvelope('brief.submit', cp.getBrief(owner, b.brief_ref));
      } else if (sub === 'show') {
        if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'pa brief show needs a brief_ref.', false, 'pa brief list');
        envelope = briefEnvelope('brief.show', cp.getBrief(owner, arg1));
      } else if (sub === 'list') {
        const briefs = cp.listBriefs(owner);
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'brief.list',
          status: 'success',
          summary: `${briefs.length} brief(s); ${briefs.filter((b) => b.needs_you).length} need you.`,
          facts: { total: briefs.length, needs_you: briefs.filter((b) => b.needs_you).length },
          list_resource: 'briefs',
          list_rows: briefs.map((b) => ({ id: b.brief_ref, columns: [b.state, b.title, `red=${b.red_rounds}/3`], facts: { state: b.state, needs_you: b.needs_you } })),
          evidence: briefs.slice(0, 10).map((b) => b.brief_ref),
          actions: [],
          data: { briefs },
        };
      } else throw new ControlPlaneApiError(400, 'unknown_command', `Unknown brief subcommand "${sub}".`, false, 'pa help');
    } else if (group === 'runtime') {
      if (sub !== 'probe' || !arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'Usage: pa runtime probe <runtime_ref> [--json].', false, 'pa runtime probe rt_pa_native --json');
      const p = cp.probeRuntime(arg1);
      const c = p.capabilities;
      envelope = {
        spec_version: '1.0',
        mode,
        command: 'runtime.probe',
        status: 'success',
        summary: `${p.display_name}: ${p.state}; model runs ${p.model_runs.available ? 'available' : `unavailable (${p.model_runs.detail})`}.`,
        facts: { runtime_ref: p.runtime_ref, state: p.state, trust_tier: c.trust_tier, cancel: c.cancel, gateway_wire: c.gateway_wire.join(',') || 'none', model_runs: p.model_runs.available, ...(p.version ? { version: p.version } : {}) },
        ...(p.model_runs.available ? {} : { risks: [`model_runs: ${p.model_runs.detail}`] }),
        evidence: [p.runtime_ref],
        actions: [],
        data: p,
      };
    } else if (group === 'gateway') {
      if (sub !== 'tokens') throw new ControlPlaneApiError(400, 'unknown_command', `Unknown gateway subcommand "${sub}".`, false, 'pa help');
      const tokens = cp.gateway.listTokens(owner);
      const active = tokens.filter((t) => t.state === 'active').length;
      envelope = {
        spec_version: '1.0',
        mode,
        command: 'gateway.tokens',
        status: 'success',
        summary: `Model gateway ${cp.gateway.port ? `on 127.0.0.1:${cp.gateway.port}` : 'not running'}; ${active} active of ${tokens.length} token(s).`,
        facts: { port: cp.gateway.port ?? 'none', active_tokens: active, total_tokens: tokens.length, routes: cp.gateway.listRoutes().length },
        list_resource: 'gateway_tokens',
        list_rows: tokens.map((t) => ({
          id: t.token_ref,
          columns: [`state=${t.state}`, `run=${t.scope.run_ref}`, `bot=${t.scope.bot_ref}`, `route=${t.scope.route_ref}`, `expires=${t.expires_at}`],
          facts: { state: t.state, run_ref: t.scope.run_ref, bot_ref: t.scope.bot_ref, route_ref: t.scope.route_ref },
        })),
        evidence: tokens.slice(0, 10).map((t) => t.token_ref),
        actions: [],
        data: { schema: 'lares.gateway_token.v1', port: cp.gateway.port ?? null, tokens, routes: cp.gateway.listRoutes() },
      };
    } else if (group === 'worktree') {
      if (sub === 'list') {
        const worktrees = cp.worktrees.listLeases(owner);
        const firstId = worktrees[0]?.worktree_ref ?? 'wt_seed_research_01';
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'worktree.list',
          status: 'success',
          summary: `Listed ${worktrees.length} product worktree lease(s).`,
          list_resource: 'worktrees',
          list_rows: worktrees.map((w) => ({
            id: w.worktree_ref,
            columns: [
              `branch=${w.branch}`,
              `status=${w.lease_status}`,
              `writer=${w.active_writer_run_ref ?? 'none'}`,
              `dirty=${w.dirty_file_count}`,
              w.worktree_path_label,
            ],
            facts: {
              branch: w.branch,
              lease_status: w.lease_status,
              writer_run_ref: w.active_writer_run_ref ?? 'none',
              dirty_file_count: w.dirty_file_count,
              ahead_count: w.ahead_count,
            },
          })),
          actions: [{ name: 'next', command: `pa worktree cleanup ${firstId}` }],
          data: { worktrees },
        };
      } else if (sub === 'acquire') {
        const idem = typeof flags['idempotency-key'] === 'string' ? flags['idempotency-key'] : undefined;
        const branch = typeof flags.branch === 'string' ? flags.branch : undefined;
        const res = cp.createWorktree(owner, { branch }, idem);
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'worktree.acquire',
          status: 'success',
          summary: `Acquired worktree lease ${res.worktree.worktree_ref} on branch ${res.worktree.branch}.`,
          facts: {
            worktree_ref: res.worktree.worktree_ref,
            branch: res.worktree.branch,
            lease_status: res.worktree.lease_status,
            path_label: res.worktree.worktree_path_label,
          },
          evidence: [res.worktree.worktree_ref],
          actions: [{ name: 'next', command: 'pa worktree list' }],
          data: res,
        };
      } else if (sub === 'release') {
        if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing worktree_ref.', false, 'pa worktree list');
        const res = cp.releaseWorktree(owner, arg1, { force: Boolean(flags.force) });
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'worktree.release',
          status: 'success',
          summary: `Released worktree lease ${res.worktree.worktree_ref}.`,
          facts: {
            worktree_ref: res.worktree.worktree_ref,
            lease_status: res.worktree.lease_status,
          },
          evidence: [res.worktree.worktree_ref],
          actions: [{ name: 'next', command: `pa worktree cleanup ${res.worktree.worktree_ref}` }],
          data: res,
        };
      } else if (sub === 'cleanup') {
        if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing worktree_ref.', false, 'pa worktree list');
        const res = cp.cleanupWorktree(owner, arg1, {
          force_discard_dirty: Boolean(flags['force-discard-dirty']),
        });
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'worktree.cleanup',
          status: 'success',
          summary: `Cleaned up worktree ${res.worktree.worktree_ref} (status=${res.worktree.lease_status}).`,
          facts: {
            worktree_ref: res.worktree.worktree_ref,
            lease_status: res.worktree.lease_status,
          },
          evidence: [res.worktree.worktree_ref],
          actions: [{ name: 'next', command: 'pa worktree list' }],
          data: res,
        };
      } else {
        throw new ControlPlaneApiError(400, 'unknown_command', `Unknown worktree subcommand "${sub}".`, false, 'pa help');
      }
    } else if (group === 'checkpoint') {
      if (sub === 'list') {
        if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing run_ref.', false, 'pa run list');
        const res = cp.listRunCheckpoints(owner, arg1);
        const firstChk = res.checkpoints[0]?.checkpoint_ref ?? 'chk_seed_01';
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'checkpoint.list',
          status: 'success',
          summary: `Listed ${res.checkpoints.length} hidden-ref checkpoint(s) for ${arg1}.`,
          list_resource: 'checkpoints',
          list_rows: res.checkpoints.map((c) => ({
            id: c.checkpoint_ref,
            columns: [c.git_ref, `files=${c.diff_summary.changed_files.length}`, `+${c.diff_summary.insertions}/-${c.diff_summary.deletions}`],
            facts: {
              git_ref: c.git_ref,
              seq: c.seq,
              insertions: c.diff_summary.insertions,
              deletions: c.diff_summary.deletions,
            },
          })),
          actions: [{ name: 'next', command: `pa checkpoint restore ${firstChk} --idempotency-key idem_rest_1` }],
          data: res,
        };
      } else if (sub === 'create') {
        if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing run_ref.', false, 'pa run list');
        const idem = typeof flags['idempotency-key'] === 'string' ? flags['idempotency-key'] : undefined;
        const res = cp.createRunCheckpoint(
          owner,
          arg1,
          { label: typeof flags.label === 'string' ? flags.label : undefined },
          idem,
        );
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'checkpoint.create',
          status: 'success',
          summary: `Captured hidden Git ref checkpoint ${res.checkpoint.checkpoint_ref} (${res.checkpoint.git_ref}).`,
          facts: {
            checkpoint_ref: res.checkpoint.checkpoint_ref,
            git_ref: res.checkpoint.git_ref,
            tree_sha: res.checkpoint.tree_sha,
            changed_files: res.checkpoint.diff_summary.changed_files.length,
          },
          evidence: [res.checkpoint.checkpoint_ref, res.checkpoint.git_ref],
          actions: [{ name: 'next', command: `pa checkpoint list ${arg1}` }],
          data: res,
        };
      } else if (sub === 'restore') {
        if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing checkpoint_ref.', false, 'pa run list');
        const idem = typeof flags['idempotency-key'] === 'string' ? flags['idempotency-key'] : undefined;
        const res = cp.restoreCheckpoint(
          owner,
          arg1,
          { confirm_digest: typeof flags['confirm-digest'] === 'string' ? flags['confirm-digest'] : undefined },
          idem,
        );
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'checkpoint.restore',
          status: 'success',
          summary:
            res.status === 'needs_confirmation'
              ? `Checkpoint ${arg1} requires confirmation digest ${res.confirm_digest}.`
              : `Restored worktree to checkpoint ${arg1}.`,
          facts: {
            checkpoint_ref: arg1,
            restore_status: res.status,
            ...(res.status === 'needs_confirmation' ? { confirm_digest: res.confirm_digest } : {}),
          },
          evidence: [arg1],
          actions: [
            {
              name: 'next',
              command:
                res.status === 'needs_confirmation'
                  ? `pa checkpoint restore ${arg1} --confirm-digest ${res.confirm_digest} --idempotency-key ${idem ?? 'idem_rest_2'}`
                  : 'pa worktree list',
            },
          ],
          data: res,
        };
      } else {
        throw new ControlPlaneApiError(400, 'unknown_command', `Unknown checkpoint subcommand "${sub}".`, false, 'pa help');
      }
    } else if (group === 'triage') {
      if (sub === 'list') {
        const allItems = cp.listInboxTriage(owner);
        const needsYouOnly = Boolean(flags['needs-you']);
        const items = needsYouOnly ? allItems.filter((i) => i.needs_you) : allItems;
        const excludedCount = allItems.length - items.length;
        const first = items[0] ?? allItems[0];
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'triage.list',
          status: 'success',
          summary: `Listed ${items.length} attention triage item(s).`,
          list_resource: 'triage',
          excluded_count: excludedCount,
          list_rows: items.map((i) => ({
            id: i.target_ref,
            columns: [
              `kind=${i.target_kind}`,
              `needs_you=${i.needs_you}`,
              `reason=${i.reason ?? 'none'}`,
              `turn=${i.turn_seq}`,
            ],
            facts: {
              target_kind: i.target_kind,
              needs_you: i.needs_you,
              reason: i.reason ?? 'none',
              turn_seq: i.turn_seq,
            },
          })),
          actions: [
            {
              name: 'next',
              command: first ? `pa triage settle ${first.target_kind} ${first.target_ref}` : 'pa capabilities',
            },
          ],
          data: { items },
        };
      } else if (sub === 'settle') {
        if (!arg1 || !arg2) {
          throw new ControlPlaneApiError(400, 'missing_argument', 'Usage: pa triage settle <run|pane> <ref>.', false, 'pa triage list');
        }
        const res = await cp.settleTriageTarget(owner, arg1 as TriageTargetKind, arg2, {
          settled: flags.unsettle ? false : true,
        });
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'triage.settle',
          status: 'success',
          summary: `Updated settle state for ${arg1}:${arg2} (needs_you=${res.attention.needs_you}).`,
          facts: {
            target_kind: res.target_kind,
            target_ref: res.target_ref,
            needs_you: res.attention.needs_you,
            turn_seq: res.attention.turn_seq,
          },
          evidence: [arg2],
          actions: [{ name: 'next', command: 'pa triage list --needs-you' }],
          data: res,
        };
      } else if (sub === 'snooze') {
        if (!arg1 || !arg2) {
          throw new ControlPlaneApiError(400, 'missing_argument', 'Usage: pa triage snooze <run|pane> <ref> --minutes 30.', false, 'pa triage list');
        }
        const minutes = flags.minutes !== undefined ? Number(flags.minutes) : 30;
        const res = await cp.snoozeTriageTarget(owner, arg1 as TriageTargetKind, arg2, { minutes });
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'triage.snooze',
          status: 'success',
          summary: `Snoozed ${arg1}:${arg2} until ${res.attention.snoozed_until ?? 'cleared'}.`,
          facts: {
            target_kind: res.target_kind,
            target_ref: res.target_ref,
            needs_you: res.attention.needs_you,
            snoozed_until: res.attention.snoozed_until ?? 'none',
          },
          evidence: [arg2],
          actions: [{ name: 'next', command: 'pa triage list --needs-you' }],
          data: res,
        };
      } else {
        throw new ControlPlaneApiError(400, 'unknown_command', `Unknown triage subcommand "${sub}".`, false, 'pa help');
      }
    } else if (group === 'approval') {
      if (sub === 'list') {
        const approvals = [...cp.store.approvals.values()].filter((a) => a.owner_ref === owner);
        const firstId = approvals[0]?.ref ?? 'apr_outbound_01';
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'approval.list',
          status: 'success',
          summary: `Listed ${approvals.length} approval request(s).`,
          list_resource: 'approvals',
          list_rows: approvals.map((a) => ({
            id: a.ref,
            columns: [`status=${a.status}`, `run=${a.run_ref}`, ...(a.team_ref ? [`team=${a.team_ref}`] : [])],
            facts: {
              status: a.status,
              run_ref: a.run_ref,
            },
          })),
          actions: [{ name: 'next', command: `pa approval decide ${firstId} --decision approved` }],
          data: { approvals },
        };
      } else if (sub === 'preview') {
        if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing approval_ref.', false, 'pa approval list');
        const preview = cp.approvalGuardPreview(owner, arg1);
        if (!preview) throw new ControlPlaneApiError(404, 'not_found', `No Tier 2 guard preview for "${arg1}".`, false, 'pa approval list');
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'approval.preview',
          status: 'success',
          summary: `Tier ${preview.risk_tier} -> ${preview.target}, digest ${preview.digest_short}, revision ${preview.intent_revision}.`,
          facts: { digest_short: preview.digest_short, risk_tier: preview.risk_tier, target: preview.target, payload_digest: preview.payload_digest, intent_revision: preview.intent_revision },
          evidence: [arg1],
          actions: [{ name: 'next', command: `pa approval decide ${arg1} --decision approved --digest ${preview.payload_digest} --revision ${preview.intent_revision}` }],
          data: { preview },
        };
      } else if (sub === 'decide') {
        if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing approval_ref.', false, 'pa approval list');
        const decision = flags.decision === 'approved' ? 'approved' : flags.decision === 'denied' ? 'denied' : undefined;
        if (!decision) {
          throw new ControlPlaneApiError(400, 'missing_argument', 'Pass --decision approved|denied.', false, 'pa approval list');
        }
        const feedback = typeof flags.feedback === 'string' ? flags.feedback : undefined;
        const preview = cp.approvalGuardPreview(owner, arg1);
        let digest = typeof flags.digest === 'string' ? flags.digest : undefined;
        let revision = typeof flags.revision === 'string' && Number.isFinite(Number(flags.revision)) ? Number(flags.revision) : undefined;
        if (decision === 'approved' && preview && (!digest || revision === undefined)) {
          // Auto-fill only for a human at an interactive terminal who reads the preview and types an explicit "y".
          if (process.stdin.isTTY && process.stdout.isTTY && !flags.yes) {
            process.stderr.write(`Tier ${preview.risk_tier} -> ${preview.target}: ${preview.title}\ndigest ${preview.digest_short} (${preview.payload_digest}) revision ${preview.intent_revision}\nApprove? [y/N] `);
            const rl = createInterface({ input: process.stdin, output: process.stderr });
            const answer = await new Promise<string>((resolve) => rl.question('', resolve));
            rl.close();
            if (answer.trim().toLowerCase() !== 'y') throw new ControlPlaneApiError(400, 'approval_not_confirmed', 'Approval not confirmed.', false, `pa approval preview ${arg1}`);
            digest ??= preview.payload_digest;
            revision ??= preview.intent_revision;
          } else {
            throw new ControlPlaneApiError(412, 'guard_required', `Tier 2 approval requires --digest and --revision (see: pa approval preview ${arg1}).`, false, `pa approval preview ${arg1}`, undefined, { preview });
          }
        }
        const guards = decision === 'approved' && preview ? { expected_digest: digest, expected_revision: revision } : undefined;
        const decided = cp.decideApproval(owner, arg1, decision, feedback, guards);
        if (!decided) {
          throw new ControlPlaneApiError(404, 'not_found', `Pending approval "${arg1}" not found.`, false, 'pa approval list');
        }
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'approval.decide',
          status: 'success',
          summary: `Approval ${decided.ref} marked ${decided.status}${decided.feedback ? ' and steered subagent with feedback' : ''}${preview ? ` (tier ${preview.risk_tier}, target ${preview.target}, digest ${preview.digest_short})` : ''}.`,
          facts: {
            ...(preview ? { digest_short: preview.digest_short, risk_tier: preview.risk_tier, target: preview.target } : {}),
            approval_ref: decided.ref,
            status: decided.status,
            run_ref: decided.run_ref,
            steered_with_feedback: Boolean(decided.feedback),
          },
          evidence: [decided.ref, decided.run_ref],
          actions: [{ name: 'next', command: `pa run get ${decided.run_ref}` }],
          data: { approval: decided },
        };
      } else {
        throw new ControlPlaneApiError(400, 'unknown_command', `Unknown approval subcommand "${sub}".`, false, 'pa help');
      }
    } else if (group === 'proposal') {
      if (sub === 'list') {
        const status = typeof flags.status === 'string' ? flags.status : undefined;
        const proposals = cp.listProposals(owner, status);
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'proposal.list',
          status: 'success',
          summary: `Listed ${proposals.length} proposal(s).`,
          list_resource: 'proposals',
          list_rows: proposals.map((p) => ({
            id: p.proposal_ref,
            columns: [`status=${p.status}`, `rev=${p.revision}`, p.title],
            facts: { status: p.status, revision: p.revision },
          })),
          actions: proposals[0] ? [{ name: 'next', command: `pa proposal decide ${proposals[0].proposal_ref} --kind accept --option ${proposals[0].options[0]?.option_id ?? 'ok'} --if-match ${proposals[0].revision} --idempotency-key idem_1` }] : [],
          data: { proposals },
        };
      } else if (sub === 'create') {
        const rawJson = typeof flags['json-body'] === 'string' ? flags['json-body'] : '';
        if (!rawJson) throw new ControlPlaneApiError(400, 'missing_argument', 'Pass --json-body <json>.');
        let parsed: unknown;
        try { parsed = JSON.parse(rawJson); } catch { throw new ControlPlaneApiError(400, 'invalid_argument', '--json-body must be valid JSON.'); }
        const idemKey = typeof flags['idempotency-key'] === 'string' ? flags['idempotency-key'] : undefined;
        const created = cp.createProposal(owner, parsed, idemKey);
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'proposal.create',
          status: 'success',
          summary: `Proposal ${created.proposal.proposal_ref} created (status=${created.proposal.status}).`,
          facts: { proposal_ref: created.proposal.proposal_ref, status: created.proposal.status, replayed: created.replayed },
          evidence: [created.proposal.proposal_ref],
          actions: [{ name: 'next', command: 'pa proposal list' }],
          data: created,
        };
      } else if (sub === 'decide') {
        if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing proposal_ref.', false, 'pa proposal list');
        const idemKey = typeof flags['idempotency-key'] === 'string' ? flags['idempotency-key'] : undefined;
        const decided = await cp.decideProposal(
          owner,
          arg1,
          {
            kind: typeof flags.kind === 'string' ? flags.kind : undefined,
            option_id: typeof flags.option === 'string' ? flags.option : undefined,
            reason: typeof flags.reason === 'string' ? flags.reason : undefined,
          },
          idemKey,
          typeof flags['if-match'] === 'string' ? flags['if-match'] : undefined,
        );
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'proposal.decide',
          status: 'success',
          summary: `Proposal ${decided.proposal.proposal_ref} updated to ${decided.proposal.status}.`,
          facts: { proposal_ref: decided.proposal.proposal_ref, status: decided.proposal.status, revision: decided.proposal.revision, replayed: decided.replayed },
          evidence: [decided.proposal.proposal_ref],
          actions: [{ name: 'next', command: 'pa proposal list' }],
          data: decided,
        };
      } else {
        throw new ControlPlaneApiError(400, 'unknown_command', `Unknown proposal subcommand "${sub}".`, false, 'pa help');
      }
    } else if (group === 'template') {
      const templates = cp.listHerdrTemplates();
      envelope = {
        spec_version: '1.0',
        mode,
        command: 'template.list',
        status: 'success',
        summary: `Listed ${templates.length} controlled Herdr role template(s).`,
        list_resource: 'templates',
        list_rows: templates.map((t) => ({
          id: t.name,
          columns: [`role=${t.role}`, `cmd=${t.command}`, `ready=${t.ready}`, t.description],
          facts: {
            role: t.role,
            command: t.command,
            ready: t.ready,
          },
        })),
        actions: [{ name: 'next', command: 'pa team playbooks' }],
        data: { templates },
      };
    } else if (group === 'mcp') {
      if (sub === 'serve') {
        const rl = createInterface({ input: process.stdin, terminal: false });
        for await (const line of rl) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const req = JSON.parse(trimmed) as JsonRpcRequest;
            const resp = await handleCliMcpRpc(mcp, req, owner, !control);
            if (resp) process.stdout.write(JSON.stringify(resp) + '\n');
          } catch {
            process.stdout.write(
              JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n',
            );
          }
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      } else if (sub === 'capabilities') {
        const caps = mcp.capabilities(owner);
        const resources = availableMcpResources();
        const actions = searchActionCatalog();
        const payload = {
          schema_version: 'assistant.mcp.capabilities.v1',
          server: 'personal-assistant-mcp',
          tools: MCP_TOOLS.map((t) => t.name),
          resources: resources.map((r) => r.uri),
          action_count: actions.length,
          actions,
        };
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'mcp.capabilities',
          status: 'success',
          summary: `MCP surface exposes ${MCP_TOOLS.length} compact tools, ${resources.length} readable resources, and ${actions.length} actions.`,
          facts: {
            tool_count: MCP_TOOLS.length,
            resource_count: resources.length,
            action_count: actions.length,
          },
          evidence: resources.map((r) => r.uri),
          actions: [{ name: 'next', command: 'pa mcp search --domain team' }],
          data: {
            ...payload,
            projection_version: caps.projection_version,
            features: caps.features,
            limits: caps.limits,
          },
        };
      } else if (sub === 'search') {
        const res = mcp.search(owner, {
          query: typeof flags.query === 'string' ? flags.query : arg1,
          domain: typeof flags.domain === 'string' ? flags.domain : undefined,
        });
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'mcp.search',
          status: 'success',
          summary: `Matched ${res.action_count} MCP action(s) and ${res.playbooks.length} playbook(s).`,
          list_resource: 'actions',
          list_rows: res.actions.map((a) => ({
            id: a.action,
            columns: [`domain=${a.domain}`, `mutating=${a.mutating}`, `digest=${a.digest_sha256_16}`, a.title],
            facts: {
              domain: a.domain,
              mutating: a.mutating,
              idempotency_required: a.idempotency_required,
              digest: a.digest_sha256_16,
            },
          })),
          actions: [
            {
              name: 'next',
              command: `pa mcp execute --action ${res.actions[0]?.action ?? 'system.capabilities'}`,
            },
          ],
          data: res,
        };
      } else if (sub === 'execute') {
        const action = typeof flags.action === 'string' ? flags.action : arg1 ?? '';
        const paramsRaw = typeof flags.params === 'string' ? JSON.parse(flags.params) : {};
        const idem = typeof flags['idempotency-key'] === 'string' ? flags['idempotency-key'] : undefined;
        const confirm = typeof flags['confirm-digest'] === 'string' ? flags['confirm-digest'] : undefined;
        const res = !control && (action.startsWith('swarm.') || isDecisionAction(action) || isResearchAction(action) || isGrowthAction(action))
          ? await executeActionOnServer(owner, { action, params: paramsRaw }, idem)
          : await mcp.execute(owner, { action, params: paramsRaw, idempotency_key: idem, confirm_digest: confirm });
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'mcp.execute',
          status: 'success',
          summary: `Executed MCP action ${res.action} (digest=${res.digest_sha256_16}).`,
          facts: {
            action: res.action,
            digest_sha256_16: res.digest_sha256_16,
            status: res.status,
          },
          evidence: [`action:${res.action}`],
          actions: [{ name: 'next', command: 'pa mcp search' }],
          data: res,
        };
      } else {
        throw new ControlPlaneApiError(400, 'unknown_command', `Unknown mcp subcommand "${sub}".`, false, 'pa help');
      }
    } else if (group === 'plugin') {
      envelope = await runOfficePluginCli(sub, positionals.slice(2), flags, mode, cp.office, owner);
    } else if (group === 'fleet') {
      const hub = fleetFor(cp);
      const sub2 = positionals[1] ?? 'machines';
      if (sub2 === 'machines') {
        const list = hub.machines(owner);
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'fleet.machines',
          status: 'success',
          summary: `${list.length} fleet machine(s).`,
          facts: { machine_count: list.length },
          list_resource: 'machines',
          list_rows: list.map((m) => ({ id: m.machine_ref, columns: [m.machine_ref, m.label, m.state, m.heat], facts: { label: m.label, state: m.state, heat: m.heat } })),
          data: { machines: list },
        };
      } else if (sub2 === 'ports') {
        const mref = arg1 ?? 'mach_local';
        const ports = await hub.portsList(owner, mref, flags['include-system'] === true);
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'fleet.ports',
          status: 'success',
          summary: `${ports.length} listening port(s) on ${mref}.`,
          facts: { machine_ref: mref, port_count: ports.length },
          list_resource: 'ports',
          list_rows: ports.map((p) => ({ id: `${p.bind_addr}:${p.port}`, columns: [String(p.port), p.bind_addr, p.process_name ?? '-', p.protocol_hint], facts: { port: p.port, protocol_hint: p.protocol_hint, process_name: p.process_name ?? '' } })),
          data: { ports },
        };
      } else if (sub2 === 'forwards') {
        const act = positionals[2] ?? 'list';
        if (act === 'list') {
          const forwards = hub.forwardsList(owner, { machine: typeof flags.machine === 'string' ? flags.machine : undefined, thread: typeof flags.thread === 'string' ? flags.thread : undefined });
          envelope = {
            spec_version: '1.0',
            mode,
            command: 'fleet.forwards.list',
            status: 'success',
            summary: `${forwards.length} port forward(s).`,
            facts: { forward_count: forwards.length },
            list_resource: 'forwards',
            list_rows: forwards.map((f) => ({ id: f.forward_ref, columns: [f.forward_ref, f.machine_ref, String(f.remote_port), f.exposure, f.state], facts: { machine_ref: f.machine_ref, remote_port: f.remote_port, state: f.state, exposure: f.exposure } })),
            data: { forwards },
          };
        } else if (act === 'open') {
          const machineRef = typeof flags.machine === 'string' ? flags.machine : (positionals[3] ?? 'mach_local');
          const remotePort = Number(typeof flags.port === 'string' ? flags.port : positionals[4]);
          if (!Number.isInteger(remotePort)) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing --port <remote_port>.', false, 'lares fleet forwards open --machine mach_local --port 5173');
          const fwd = hub.createForward(owner, {
            machine_ref: machineRef,
            remote_port: remotePort,
            remote_host: typeof flags.host === 'string' ? flags.host : undefined,
            label: typeof flags.label === 'string' ? flags.label : undefined,
            exposure: flags.exposure === 'path_proxy' || flags.exposure === 'desktop_local' ? flags.exposure : 'preview_origin',
          });
          envelope = {
            spec_version: '1.0',
            mode,
            command: 'fleet.forwards.open',
            status: 'success',
            summary: `Opened forward ${fwd.forward_ref} -> ${fwd.remote_host}:${fwd.remote_port}.`,
            facts: { forward_ref: fwd.forward_ref, machine_ref: fwd.machine_ref, remote_port: fwd.remote_port, state: fwd.state },
            data: { forward: fwd },
          };
        } else if (act === 'stop' || act === 'rm') {
          const fref = positionals[3];
          if (!fref) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing forward_ref.');
          if (act === 'rm') {
            hub.removeForward(owner, fref);
            envelope = { spec_version: '1.0', mode, command: 'fleet.forwards.rm', status: 'success', summary: `Removed forward ${fref}.`, facts: { forward_ref: fref, removed: true }, data: { removed: true } };
          } else {
            const fwd = hub.stopForward(owner, fref);
            envelope = { spec_version: '1.0', mode, command: 'fleet.forwards.stop', status: 'success', summary: `Stopped forward ${fref}.`, facts: { forward_ref: fref, state: fwd.state }, data: { forward: fwd } };
          }
        } else {
          throw new ControlPlaneApiError(400, 'unknown_command', `Unknown fleet forwards subcommand "${act}".`);
        }
      } else {
        throw new ControlPlaneApiError(400, 'unknown_command', `Unknown fleet subcommand "${sub2}".`);
      }
    } else if (group === 'auth') {
      const sub2 = positionals[1] ?? 'status';
      const r = await runAuthCli(sub2, arg1);
      envelope = {
        spec_version: '1.0',
        mode,
        command: `auth.${sub2}`.replace(/[^a-z0-9.-]/gi, ''),
        status: 'success',
        summary: r.summary,
        facts: r.facts,
        ...(r.rows ? { list_rows: r.rows, list_resource: 'auth_devices' } : {}),
        ...(r.risks ? { risks: r.risks } : {}),
        actions: [{ name: 'devices', command: 'pa auth devices' }],
        ...(r.data ? { data: r.data } : {}),
      };
    } else if (group === 'migrate') {
      const fromRaw = typeof flags.from === 'string' ? flags.from : positionals[1];
      if (fromRaw !== 'hermes' && fromRaw !== 'openclaw') {
        throw new ControlPlaneApiError(400, 'missing_argument', 'pa migrate requires --from hermes or --from openclaw.', false, 'pa migrate --from hermes --dry-run');
      }
      const sourceDir = typeof flags['source-dir'] === 'string' ? flags['source-dir'] : undefined;
      const dryRun = Boolean(flags['dry-run']);
      const idem = typeof flags['idempotency-key'] === 'string' ? flags['idempotency-key'] : undefined;
      const report = cp.migrateLegacy(owner, {
        from: fromRaw,
        sourceDir,
        dryRun,
        idempotencyKey: idem,
      });
      envelope = {
        spec_version: '1.0',
        mode,
        command: 'system.migrate',
        status: 'success',
        summary: `${dryRun ? '[Dry-Run] ' : ''}Migrated from ${report.from}: ${report.imported_bots.length} bot(s), ${report.imported_connectors.length} connector(s), ${report.imported_transcripts.length} transcript(s); redacted ${report.redacted_secret_fields} secret field(s).`,
        facts: {
          from: report.from,
          dry_run: report.dry_run,
          replayed: report.replayed,
          imported_bots_count: report.imported_bots.length,
          imported_connectors_count: report.imported_connectors.length,
          imported_transcripts_count: report.imported_transcripts.length,
          redacted_secret_fields: report.redacted_secret_fields,
        },
        evidence: [report.source_dir_label, ...report.imported_bots, ...report.imported_connectors],
        actions: [{ name: 'next', command: 'pa capabilities --json' }],
        data: { ...report },
      };
    } else if (group === 'social') {
      const hub = socialHub(cp);
      const svc = hub.svc;
      if (sub === 'create') {
        const archetype = typeof flags.archetype === 'string' ? flags.archetype : 'company';
        const name = typeof flags.name === 'string' ? flags.name : '空间';
        const space = svc.createSpace(owner, { archetype, name });
        await svc.repo.settle();
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'social.create',
          status: 'success',
          summary: `Created ${space.archetype} space ${space.name}.`,
          facts: { space_ref: space.space_ref, archetype: space.archetype, bots: space.bot_refs.length },
          evidence: [space.space_ref],
          actions: [{ name: 'next', command: `pa social memory ${space.space_ref} --context-pack --json` }],
          data: { space },
        };
      } else if (sub === 'memory') {
        if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing space_ref.', false, 'pa social spaces');
        if (flags['context-pack']) {
          const tastes = (hub.taste.list(owner, 'active').rules as Array<{ text?: string }>).map((r) => r.text ?? '').filter(Boolean);
          const pack = svc.contextPack(owner, arg1, tastes);
          envelope = {
            spec_version: '1.0',
            mode,
            command: 'social.memory.context_pack',
            status: 'success',
            summary: `Exported ContextPack (${pack.byte_length}/${pack.max_bytes} bytes, ${pack.active_facts.length} active fact(s)).`,
            facts: { space_ref: arg1, byte_length: pack.byte_length, active_facts: pack.active_facts.length },
            evidence: [arg1, ...pack.active_facts.map((f) => f.fact_ref)],
            actions: [{ name: 'next', command: `pa social memory ${arg1} --json` }],
            data: { ...pack },
          };
        } else if (typeof flags.resolve === 'string') {
          const decision = typeof flags.decision === 'string' ? flags.decision : 'keep';
          const res = svc.resolveTemporalFact(owner, arg1, flags.resolve, decision);
          await svc.repo.settle();
          envelope = {
            spec_version: '1.0',
            mode,
            command: 'social.memory.resolve',
            status: 'success',
            summary: `Resolved temporal fact ${flags.resolve} (${decision}) -> ${res.resolved.status}.`,
            facts: { space_ref: arg1, fact_ref: flags.resolve, status: res.resolved.status, active_count: res.active.length },
            evidence: [arg1, flags.resolve],
            actions: [{ name: 'next', command: `pa social memory ${arg1} --context-pack --json` }],
            data: { ...res },
          };
        } else if (flags.admit) {
          const topic = typeof flags.topic === 'string' ? flags.topic : '';
          const text = typeof flags.text === 'string' ? flags.text : '';
          const res = svc.admitTemporalFact(owner, arg1, topic, text, { mode: flags.contest ? 'contest' : 'supersede' });
          await svc.repo.settle();
          envelope = {
            spec_version: '1.0',
            mode,
            command: 'social.memory.admit',
            status: 'success',
            summary: `Admitted temporal fact ${res.fact.fact_ref} (${res.fact.status}) on topic "${topic}".`,
            facts: { space_ref: arg1, fact_ref: res.fact.fact_ref, status: res.fact.status, active_count: res.active.length },
            evidence: [arg1, res.fact.fact_ref],
            actions: [{ name: 'next', command: `pa social memory ${arg1} --context-pack --json` }],
            data: { ...res },
          };
        } else {
          const listed = svc.listTemporalFacts(owner, arg1);
          envelope = {
            spec_version: '1.0',
            mode,
            command: 'social.memory.list',
            status: 'success',
            summary: `${listed.facts.length} temporal fact(s) in ${arg1}.`,
            facts: { space_ref: arg1, count: listed.facts.length },
            evidence: listed.facts.map((f) => f.fact_ref),
            list_resource: 'temporal_facts',
            list_rows: listed.facts.map((f) => ({ id: f.fact_ref, columns: [f.topic, f.status, f.text] })),
            actions: [{ name: 'next', command: `pa social memory ${arg1} --admit --topic goal --text "Ship V3" --json` }],
            data: { ...listed },
          };
        }
      } else if (sub === 'verify') {
        const author = typeof flags.author === 'string' ? flags.author : '';
        const reviewer = typeof flags.reviewer === 'string' ? flags.reviewer : '';
        const checkSet = new Set(
          (typeof flags.checks === 'string' ? flags.checks : 'citation,budget,consistency,taste')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        );
        const checks = {
          citation: checkSet.has('citation'),
          budget: checkSet.has('budget'),
          consistency: checkSet.has('consistency'),
          taste: checkSet.has('taste'),
        };
        const missionRef = typeof flags.mission === 'string' ? flags.mission : undefined;
        const receipt = hub.verifier.verify(owner, {
          author_ref: author,
          reviewer_ref: reviewer,
          ...(typeof flags.round === 'string' ? { round: Number(flags.round) } : {}),
          ...(missionRef ? { target_kind: 'mission', target_ref: missionRef } : {}),
          ...(typeof flags.group === 'string' ? { group_ref: flags.group } : {}),
          checks,
        });
        if (missionRef) {
          hub.missions.attachVerification(owner, missionRef, {
            receipt_ref: receipt.receipt_ref,
            verdict: receipt.verdict,
            reviewer_ref: receipt.reviewer_ref,
            round: receipt.round,
            failed: receipt.failed,
            at: receipt.at,
          });
        }
        await svc.repo.settle();
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'social.verify',
          status: 'success',
          summary: `Verification ${receipt.receipt_ref}: verdict=${receipt.verdict} (round ${receipt.round}).`,
          facts: { receipt_ref: receipt.receipt_ref, verdict: receipt.verdict, round: receipt.round, failed_count: receipt.failed.length },
          evidence: [receipt.receipt_ref, ...(missionRef ? [missionRef] : [])],
          actions: [{ name: 'next', command: 'pa capabilities --json' }],
          data: { ...receipt },
        };
      } else if (sub === 'watchers') {
        if (flags.ingest) {
          if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing space_ref for watcher ingest.', false, 'pa social spaces');
          const receipt = hub.watchers.ingest(owner, {
            space_ref: arg1,
            source: typeof flags.source === 'string' ? flags.source : 'mail',
            summary: typeof flags.summary === 'string' ? flags.summary : '',
            idempotency_key: typeof flags['idempotency-key'] === 'string' ? flags['idempotency-key'] : '',
            ...(typeof flags.watcher === 'string' ? { watcher_ref: flags.watcher } : {}),
            ...(typeof flags.ceiling === 'string' ? { autonomy_ceiling: Number(flags.ceiling) } : {}),
          });
          await svc.repo.settle();
          envelope = {
            spec_version: '1.0',
            mode,
            command: 'social.watchers.ingest',
            status: 'success',
            summary: `Watcher event ${receipt.status}${receipt.event_ref ? ` (${receipt.event_ref})` : ''}.`,
            facts: {
              space_ref: arg1,
              status: receipt.status,
              ...(receipt.code ? { code: receipt.code } : {}),
              ...(receipt.event_ref ? { event_ref: receipt.event_ref } : {}),
            },
            evidence: [arg1, ...(receipt.event_ref ? [receipt.event_ref] : [])],
            actions: [{ name: 'next', command: `pa social watchers ${arg1} --json` }],
            data: { ...receipt },
          };
        } else {
          const listed = hub.watchers.list(owner, arg1);
          envelope = {
            spec_version: '1.0',
            mode,
            command: 'social.watchers.list',
            status: 'success',
            summary: `${listed.events.length} watcher wake event(s).`,
            facts: { count: listed.events.length },
            evidence: listed.events.map((e) => e.event_ref),
            list_resource: 'watcher_events',
            list_rows: listed.events.map((e) => ({ id: e.event_ref, columns: [e.source, e.watcher_ref, e.summary] })),
            actions: [{ name: 'next', command: 'pa social spaces --json' }],
            data: { ...listed },
          };
        }
      } else if (sub === 'copilot') {
        if (typeof flags.resume === 'string') {
          const resumed = hub.copilot.resumeTakeover(owner, flags.resume);
          await svc.repo.settle();
          envelope = {
            spec_version: '1.0',
            mode,
            command: 'social.copilot.resume',
            status: 'success',
            summary: `Resumed browser takeover ${resumed.takeover_ref}.`,
            facts: { takeover_ref: resumed.takeover_ref, status: resumed.status },
            evidence: [resumed.takeover_ref],
            actions: [{ name: 'next', command: 'pa capabilities --json' }],
            data: { ...resumed },
          };
        } else if (flags.takeover) {
          if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing space_ref.', false, 'pa social spaces');
          const tko = hub.copilot.requestTakeover(owner, {
            space_ref: arg1,
            reason: typeof flags.reason === 'string' ? flags.reason : 'login_wall',
            ...(typeof flags.url === 'string' ? { url: flags.url } : {}),
            ...(typeof flags.group === 'string' ? { group_ref: flags.group } : {}),
          });
          await svc.repo.settle();
          envelope = {
            spec_version: '1.0',
            mode,
            command: 'social.copilot.takeover',
            status: 'success',
            summary: `Requested browser human takeover ${tko.takeover_ref} (${tko.reason}).`,
            facts: { space_ref: arg1, takeover_ref: tko.takeover_ref, reason: tko.reason, status: tko.status },
            evidence: [arg1, tko.takeover_ref],
            actions: [{ name: 'next', command: `pa social copilot ${arg1} --resume ${tko.takeover_ref} --json` }],
            data: { ...tko },
          };
        } else {
          const listed = hub.copilot.list(owner, arg1);
          envelope = {
            spec_version: '1.0',
            mode,
            command: 'social.copilot.list',
            status: 'success',
            summary: `${listed.takeovers.length} takeover(s), ${listed.playbooks.length} browser playbook(s).`,
            facts: { takeovers: listed.takeovers.length, playbooks: listed.playbooks.length },
            evidence: [...listed.takeovers.map((t) => t.takeover_ref), ...listed.playbooks.map((p) => p.playbook_ref)],
            actions: [{ name: 'next', command: 'pa social spaces --json' }],
            data: { ...listed },
          };
        }
      } else if (sub === 'federation') {
        if (typeof flags.revoke === 'string') {
          const rev = hub.federation.revokeGuestPass(owner, flags.revoke);
          await svc.repo.settle();
          envelope = {
            spec_version: '1.0',
            mode,
            command: 'social.federation.revoke',
            status: 'success',
            summary: `Revoked guest pass ${rev.pass.pass_ref}.`,
            facts: { pass_ref: rev.pass.pass_ref, status: rev.pass.status },
            evidence: [rev.pass.pass_ref],
            actions: [{ name: 'next', command: 'pa social spaces --json' }],
            data: { ...rev },
          };
        } else if (flags['issue-guest']) {
          if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing space_ref.', false, 'pa social spaces');
          const issued = hub.federation.issueGuestPass(owner, {
            space_ref: arg1,
            group_ref: typeof flags.group === 'string' ? flags.group : '',
            guest_label: typeof flags.label === 'string' ? flags.label : 'guest-agent',
            ...(typeof flags['max-turns'] === 'string' ? { max_turns: Number(flags['max-turns']) } : {}),
          });
          await svc.repo.settle();
          envelope = {
            spec_version: '1.0',
            mode,
            command: 'social.federation.guest_pass',
            status: 'success',
            summary: `Issued guest pass ${issued.pass.pass_ref} for ${issued.pass.guest_label}.`,
            facts: { pass_ref: issued.pass.pass_ref, max_turns: issued.pass.max_turns, autonomy_ceiling: issued.pass.autonomy_ceiling },
            evidence: [arg1, issued.pass.pass_ref],
            actions: [{ name: 'next', command: `pa social federation ${arg1} --revoke ${issued.pass.pass_ref} --json` }],
            data: { pass: issued.pass },
          };
        } else {
          const mirrors = hub.federation.listMirrors(owner, arg1);
          const passes = hub.federation.listGuestPasses(owner, arg1);
          envelope = {
            spec_version: '1.0',
            mode,
            command: 'social.federation.list',
            status: 'success',
            summary: `${mirrors.mirrors.length} mirror(s), ${passes.passes.length} guest pass(es).`,
            facts: { mirrors: mirrors.mirrors.length, guest_passes: passes.passes.length },
            evidence: [...mirrors.mirrors.map((m) => m.mirror_ref), ...passes.passes.map((p) => p.pass_ref)],
            actions: [{ name: 'next', command: 'pa social spaces --json' }],
            data: { mirrors: mirrors.mirrors, guest_passes: passes.passes },
          };
        }
      } else {
        const spaces = svc.listSpaces(owner);
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'social.spaces',
          status: 'success',
          summary: `${spaces.length} social space(s).`,
          facts: { count: spaces.length },
          evidence: spaces.map((s) => s.space_ref),
          actions: [{ name: 'next', command: 'pa social create --archetype company --name HQ --json' }],
          data: { spaces },
          list_rows: spaces.map((s) => ({ id: s.space_ref, columns: [s.name, s.archetype] })),
        };
      }
    } else if (group === 'media' && resolveExtensionFlagsFromEnv().vertical_media) {
      const svc = mediaServiceFor(cp);
      if (sub === 'submit') {
        const idem = typeof flags['idempotency-key'] === 'string' ? flags['idempotency-key'] : undefined;
        const kind = typeof flags.kind === 'string' ? flags.kind : 'image';
        const prompt = typeof flags.prompt === 'string' ? flags.prompt : '';
        const out = await svc.submitJob(owner, idem, {
          kind,
          prompt,
          ...(typeof flags.route === 'string' ? { route: flags.route } : {}),
          ...(typeof flags.mode === 'string' ? { mode: flags.mode } : {}),
          ...(typeof flags.aspect === 'string' ? { aspect_ratio: flags.aspect } : {}),
          ...(typeof flags.size === 'string' ? { size: flags.size } : {}),
          ...(typeof flags.quality === 'string' ? { quality: flags.quality } : {}),
          ...(typeof flags.duration === 'string' ? { duration_s: Number(flags.duration) } : {}),
          ...(typeof flags.resolution === 'string' ? { resolution: flags.resolution } : {}),
          ...(typeof flags.lane === 'string' ? { lane: flags.lane } : {}),
          ...(typeof flags.uri === 'string' ? { reference_uris: flags.uri.split(',').filter(Boolean) } : {}),
          ...(flags.confirm === true ? { confirmed: true } : {}),
        });
        const job = out.job as Record<string, unknown>;
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'media.generate',
          status: 'success',
          summary: `Media job ${String(job.job_ref)} (${String(job.kind)} via ${String(job.route)}) -> ${String(job.status)}.`,
          facts: {
            job_ref: String(job.job_ref),
            kind: String(job.kind),
            route: String(job.route),
            status: String(job.status),
            model_ref: String(job.model_ref),
            size: String(job.size),
          },
          evidence: [String(job.job_ref), ...((job.artifact_refs as string[]) ?? [])],
          actions: [{ name: 'inspect', command: `pa media get ${String(job.job_ref)} --json` }],
          data: out,
        };
      } else if (sub === 'reconcile') {
        if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing job_ref.', false, 'pa media list --json');
        const out = await svc.reconcileJob(owner, arg1);
        const job = out.job as Record<string, unknown>;
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'media.reconcile',
          status: 'success',
          summary: `Reconciled media job ${arg1}: ${String(out.resolution)}.`,
          facts: { job_ref: arg1, resolution: String(out.resolution), status: String(job.status) },
          evidence: [arg1],
          actions: [{ name: 'inspect', command: `pa media get ${arg1} --json` }],
          data: out,
        };
      } else if (sub === 'adopt') {
        const cand = typeof flags.candidate === 'string' ? flags.candidate : '';
        if (!arg1 || !cand) throw new ControlPlaneApiError(400, 'missing_argument', 'Usage: pa media adopt <job_ref> --candidate <cand_id>');
        const out = await svc.adoptCandidate(owner, arg1, cand);
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'media.adopt',
          status: 'success',
          summary: `Adopted candidate ${cand} on media job ${arg1}.`,
          facts: { job_ref: arg1, candidate_id: cand },
          evidence: [arg1],
          actions: [{ name: 'inspect', command: `pa media get ${arg1} --json` }],
          data: out,
        };
      } else if (sub === 'get') {
        if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing job_ref.');
        const job = svc.getJob(owner, arg1);
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'media.get',
          status: 'success',
          summary: `Media job ${arg1} is ${String(job.status)}.`,
          facts: { job_ref: arg1, status: String(job.status), route: String(job.route) },
          evidence: [arg1],
          actions: [{ name: 'list', command: 'pa media list --json' }],
          data: { job },
        };
      } else {
        const jobs = svc.listJobs(owner);
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'media.list',
          status: 'success',
          summary: `${jobs.length} media job(s).`,
          facts: { count: jobs.length },
          evidence: jobs.map((j) => String(j.job_ref)),
          list_resource: 'media_jobs',
          list_rows: jobs.map((j) => ({ id: String(j.job_ref), columns: [String(j.kind), String(j.route), String(j.status)] })),
          actions: [{ name: 'submit', command: 'pa media submit --kind image --prompt "示例" --idempotency-key k1 --json' }],
          data: { jobs },
        };
      }
    } else if (group === 'crew' && resolveExtensionFlagsFromEnv().vertical_scenarios) {
      const svc = scenarioServiceFor(cp);
      if (sub === 'create') {
        const title = typeof flags.title === 'string' ? flags.title : arg1 ?? '新创作剧组';
        const session = svc.createCrewSession(owner, {
          title,
          ...(typeof flags.scenario === 'string' ? { scenario_id: flags.scenario } : {}),
          ...(typeof flags['thread-kind'] === 'string' ? { thread_kind: flags['thread-kind'] } : {}),
          ...(typeof flags['thread-ref'] === 'string' ? { thread_ref: flags['thread-ref'] } : {}),
        });
        await commerceHub(cp).store.settle();
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'crew.session.create',
          status: 'success',
          summary: `Created crew session ${session.session_ref} (${session.scenario_id}).`,
          facts: { session_ref: session.session_ref, scenario_id: session.scenario_id, playbook_id: session.playbook_id },
          evidence: [session.session_ref],
          actions: [{ name: 'freeze', command: `pa crew freeze ${session.session_ref} --anchor anchor_lead_1 --uri eikona://artifact/lead_1 --json` }],
          data: { session },
        };
      } else if (sub === 'freeze') {
        const anchorId = typeof flags.anchor === 'string' ? flags.anchor : '';
        const uri = typeof flags.uri === 'string' ? flags.uri : '';
        if (!arg1 || !anchorId || !uri) throw new ControlPlaneApiError(400, 'missing_argument', 'Usage: pa crew freeze <session_ref> --anchor <id> --uri <uri>');
        const session = svc.freezeAnchor(owner, arg1, anchorId, uri);
        await commerceHub(cp).store.settle();
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'crew.anchor.freeze',
          status: 'success',
          summary: `Frozen anchor ${anchorId} on ${arg1}.`,
          facts: { session_ref: arg1, anchor_id: anchorId, frozen: true },
          evidence: [arg1, uri],
          actions: [{ name: 'render', command: `pa crew render ${arg1} --confirm --json` }],
          data: { session },
        };
      } else if (sub === 'render') {
        if (!arg1) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing session_ref.');
        const session = await svc.renderEpisodeBatch(owner, arg1, {
          lane: flags.lane === 'off_peak' ? 'off_peak' : 'fast',
          confirmed: flags.confirm === true,
        });
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'crew.episode.render',
          status: 'success',
          summary: `Rendered ${session.shots.length} shot(s) for ${arg1}.`,
          facts: { session_ref: arg1, shot_count: session.shots.length },
          evidence: [arg1, ...(session.solocut_bundle_ref ? [session.solocut_bundle_ref] : [])],
          actions: [{ name: 'reroll', command: `pa crew reroll ${arg1} --shot shot_1 --slot video_clip --confirm --json` }],
          data: { session },
        };
      } else if (sub === 'reroll') {
        const shotId = typeof flags.shot === 'string' ? flags.shot : '';
        const slot = (typeof flags.slot === 'string' ? flags.slot : '') as ShotSlotKind;
        if (!arg1 || !shotId || !slot) throw new ControlPlaneApiError(400, 'missing_argument', 'Usage: pa crew reroll <session_ref> --shot <shot_id> --slot <slot>');
        const out = await svc.rerollShotSlot(owner, arg1, shotId, {
          slot,
          ...(typeof flags.prompt === 'string' ? { prompt_override: flags.prompt } : {}),
          ...(typeof flags.dialogue === 'string' ? { dialogue_override: flags.dialogue } : {}),
          confirmed: flags.confirm === true,
        });
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'crew.shot.reroll',
          status: 'success',
          summary: `Rerolled ${slot} on ${shotId} (${arg1}).`,
          facts: { session_ref: arg1, shot_id: shotId, slot, revision: out.rerolled_shot.revision },
          evidence: [arg1],
          actions: [{ name: 'matrix', command: 'pa crew matrix --json' }],
          data: out,
        };
      } else if (sub === 'skillify') {
        const idem = typeof flags['idempotency-key'] === 'string' ? flags['idempotency-key'] : undefined;
        const sourceKind = flags['source-kind'] === 'crew_session' || flags['source-kind'] === 'lesson' ? flags['source-kind'] : 'run';
        const sourceRef = typeof flags['source-ref'] === 'string' ? flags['source-ref'] : arg1 ?? 'manual';
        const out = svc.skillify(owner, idem, {
          source_kind: sourceKind,
          source_ref: sourceRef,
          ...(typeof flags.name === 'string' ? { name: flags.name } : {}),
          ...(typeof flags.lesson === 'string' ? { lesson_rule: flags.lesson } : {}),
          create_prompt_app: flags['prompt-app'] === true,
        });
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'playbook.skillify',
          status: 'success',
          summary: `Skillified ${sourceKind}:${sourceRef} -> ${String(out.title)}.`,
          facts: { title: String(out.title), executable_code: Boolean(out.executable_code), manifest_digest: String(out.manifest_digest) },
          evidence: [sourceRef],
          actions: [{ name: 'matrix', command: 'pa crew matrix --json' }],
          data: out,
        };
      } else if (sub === 'egress-check') {
        const text = typeof flags.text === 'string' ? flags.text : arg1 ?? '';
        const check = evaluateSensitiveEgress(text, typeof flags.channel === 'string' ? flags.channel : 'external');
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'crew.egress_preflight',
          status: 'success',
          summary: `Egress preflight verdict: ${check.verdict} (Tier ${check.approval_tier}).`,
          facts: { verdict: check.verdict, approval_tier: check.approval_tier, finding_count: check.findings.length },
          evidence: [],
          actions: [{ name: 'capabilities', command: 'pa capabilities --json' }],
          data: { ...check },
        };
      } else {
        const scenarios = svc.listMatrix();
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'crew.matrix',
          status: 'success',
          summary: `${scenarios.length} scenario(s) in Lares matrix.`,
          facts: { count: scenarios.length },
          evidence: scenarios.map((s) => s.scenario_id),
          list_resource: 'scenarios',
          list_rows: scenarios.map((s) => ({ id: s.scenario_id, columns: [s.readiness, s.playbook_id, s.recommended_pane] })),
          actions: [{ name: 'create', command: 'pa crew create --scenario lares-scenario-manga-drama --title "EP01" --json' }],
          data: { scenarios },
        };
      }
    } else if (group === 'pane') {
      const svc = paneServiceFor(cp);
      if (sub === 'deck') {
        const tKind = arg1 === 'team' ? 'team' : 'bot';
        const tRef = positionals[3] ?? 'bot_chief_of_staff';
        const deck = svc.getThreadPaneDeck(owner, tKind, tRef, {
          ...(typeof flags.space === 'string' ? { space_ref: flags.space } : {}),
        });
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'pane.deck.get',
          status: 'success',
          summary: `Recommended pane for ${tKind}:${tRef} -> ${String(deck.recommended_pane)}.`,
          facts: { thread_key: `${tKind}:${tRef}`, recommended_pane: String(deck.recommended_pane) },
          evidence: [`${tKind}:${tRef}`],
          actions: [{ name: 'hud', command: 'pa pane hud --json' }],
          data: deck,
        };
      } else if (sub === 'webapp-publish') {
        const idem = typeof flags['idempotency-key'] === 'string' ? flags['idempotency-key'] : undefined;
        const out = svc.publishWebApp(owner, idem, {
          title: typeof flags.title === 'string' ? flags.title : '动态看板',
          html: typeof flags.html === 'string' ? flags.html : '<div>App</div>',
          ...(typeof flags['thread-kind'] === 'string' ? { thread_kind: flags['thread-kind'] } : {}),
          ...(typeof flags['thread-ref'] === 'string' ? { thread_ref: flags['thread-ref'] } : {}),
        });
        await commerceHub(cp).store.settle();
        const site = out.site as Record<string, unknown>;
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'pane.webapp.publish',
          status: 'success',
          summary: `Published sandboxed webapp ${String(site.site_ref)}.`,
          facts: { site_ref: String(site.site_ref), iframe_sandbox: String(site.iframe_sandbox), allow_same_origin: Boolean(site.allow_same_origin) },
          evidence: [String(site.site_ref)],
          actions: [{ name: 'list', command: 'pa pane webapp-list --json' }],
          data: out,
        };
      } else if (sub === 'webapp-list') {
        const sites = svc.listSites(owner);
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'pane.webapp.list',
          status: 'success',
          summary: `${sites.length} hosted webapp(s).`,
          facts: { count: sites.length },
          evidence: sites.map((s) => String(s.site_ref)),
          data: { sites },
        };
      } else {
        const hud = svc.buildAmbientHud(owner);
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'pane.hud',
          status: 'success',
          summary: `Ambient HUD (${hud.budget_and_credits.billing_mode}/${hud.budget_and_credits.tier}, ${hud.agent_team_pulse.active_runs} active runs).`,
          facts: {
            billing_mode: hud.budget_and_credits.billing_mode,
            tier: hud.budget_and_credits.tier,
            active_runs: hud.agent_team_pulse.active_runs,
            auto_turn_cap: hud.agent_team_pulse.auto_turn_cap,
          },
          evidence: [],
          actions: [{ name: 'deck', command: 'pa pane deck bot bot_chief_of_staff --json' }],
          data: { hud },
        };
      }
    } else if (group === 'bot') {
      if (sub === 'catalog') {
        const domain = typeof flags.domain === 'string' ? (flags.domain as never) : undefined;
        const archetypes = listLaresArchetypes(domain);
        const packs = listLaresPacks();
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'bot.catalog',
          status: 'success',
          summary: `Listed ${archetypes.length} Lares bot archetype(s) and ${packs.length} pack(s).`,
          list_resource: 'bots',
          list_rows: archetypes.map((a) => ({
            id: a.archetype_id,
            columns: [`domain=${a.domain}`, `dialect=${a.persona.dialect}`, `realism=${a.persona.realism_tier}`, a.display_name],
            facts: {
              domain: a.domain,
              dialect: a.persona.dialect,
              realism_tier: a.persona.realism_tier,
              spice_level: a.persona.spice_level,
            },
          })),
          evidence: archetypes.map((a) => a.manifest_digest),
          actions: [{ name: 'eval', command: 'pa bot eval --json' }],
          data: { archetypes, packs },
        };
      } else if (sub === 'dossier') {
        const botRef = arg1;
        if (!botRef) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing bot_ref.', false, 'pa bot catalog');
        const dossier = cp.lares.ensureDossier(owner, botRef);
        const feeling = cp.lares.getFeeling(owner, botRef, cp.store.deviceLocked.get(owner) ?? false);
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'bot.dossier',
          status: 'success',
          summary: `Dossier for ${dossier.display_name} (${dossier.archetype_id}, ${dossier.persona.dialect}).`,
          facts: {
            bot_id: dossier.bot_id,
            archetype_id: dossier.archetype_id,
            dialect: dossier.persona.dialect,
            realism_tier: dossier.persona.realism_tier,
            mood: feeling.mood_label,
          },
          evidence: [dossier.manifest_digest],
          actions: [{ name: 'feeling', command: `pa bot feeling ${botRef} --json` }],
          data: { dossier, feeling },
        };
      } else if (sub === 'feeling') {
        const botRef = arg1;
        if (!botRef) throw new ControlPlaneApiError(400, 'missing_argument', 'Missing bot_ref.', false, 'pa bot catalog');
        const locked = cp.store.deviceLocked.get(owner) ?? false;
        const feeling = cp.lares.getFeeling(owner, botRef, locked);
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'bot.feeling',
          status: 'success',
          summary: `${botRef}: ${feeling.mood_label}, ${feeling.energy_label}.`,
          facts: {
            mood_label: feeling.mood_label,
            energy_label: feeling.energy_label,
            relation_label: feeling.relation_label,
            sleeping: feeling.sleeping,
          },
          evidence: [botRef],
          actions: [{ name: 'dossier', command: `pa bot dossier ${botRef} --json` }],
          data: { feeling, locked },
        };
      } else if (sub === 'forget') {
        const botRef = arg1;
        const phrase = typeof flags.phrase === 'string' ? flags.phrase : '';
        if (!botRef || !phrase) {
          throw new ControlPlaneApiError(400, 'missing_argument', 'Missing bot_ref or --phrase.', false, 'pa bot catalog');
        }
        const tombstone = cp.lares.forgetMemoryForever(owner, botRef, phrase);
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'bot.forget',
          status: 'success',
          summary: `Recorded never_mention tombstone ${tombstone.tombstone_ref} for ${botRef}.`,
          facts: {
            tombstone_ref: tombstone.tombstone_ref,
            bot_ref: botRef,
          },
          evidence: [tombstone.tombstone_ref],
          actions: [{ name: 'dossier', command: `pa bot dossier ${botRef} --json` }],
          data: { tombstone },
        };
      } else if (sub === 'eval') {
        const report = runOfflinePersonaEval('persona');
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'bot.eval',
          status: report.outOfCharacterRate <= 0.02 ? 'success' : 'failed',
          summary: `Persona eval: ${report.passedCases}/${report.totalCases} passed, OOC=${(report.outOfCharacterRate * 100).toFixed(1)}%, humanFP=${report.humanFalsePositives}.`,
          facts: {
            total_cases: report.totalCases,
            passed_cases: report.passedCases,
            ooc_rate: report.outOfCharacterRate,
            human_false_positives: report.humanFalsePositives,
            guard_intercept_rate: report.guardInterceptRate,
          },
          evidence: [`eval:persona:${report.passedCases}/${report.totalCases}`],
          actions: [{ name: 'catalog', command: 'pa bot catalog --json' }],
          data: { ...report },
        };
      } else {
        throw new ControlPlaneApiError(400, 'unknown_command', `Unknown bot subcommand "${sub}".`, false, 'pa help');
      }
    } else if (group === 'commerce' && resolveExtensionFlagsFromEnv().vertical_commerce) {
      const { store, commerce } = commerceHub(cp);
      if (sub === 'quote') {
        const op = (typeof flags.operation === 'string' ? flags.operation : 'image_single') as QuoteOperationKind;
        const activeHostedSites = store.list('hosted_site', owner, (s) => s.state === 'active').length;
        const q = commerce.quote(
          owner,
          {
            operation: op,
            ...(flags.lane === 'off_peak' || flags.lane === 'fast' ? { lane: flags.lane } : {}),
            ...(flags.resolution === '720p' || flags.resolution === '1080p' ? { resolution: flags.resolution } : {}),
            ...(flags.duration === '5' || flags.duration === '10' || flags.duration === '15' ? { duration_s: Number(flags.duration) as 5 | 10 | 15 } : {}),
            ...(typeof flags.shots === 'string' ? { shot_count: Number(flags.shots) } : {}),
          },
          { active_hosted_sites: activeHostedSites },
        );
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'commerce.quote',
          status: 'success',
          summary: `Quote for ${op} (${q.lane}): ${q.effective_credits} credits (${q.budget_guard_action}).`,
          facts: {
            operation: op,
            lane: q.lane,
            fast_credits: q.fast_credits,
            off_peak_credits: q.off_peak_credits,
            effective_credits: q.effective_credits,
            tier_allowed: q.tier_allowed,
            budget_guard_action: q.budget_guard_action,
          },
          evidence: [],
          actions: [{ name: 'entitlement', command: 'pa commerce entitlement --json' }],
          data: { ...q },
        };
      } else if (sub === 'configure') {
        const ent = commerce.configureEntitlement(owner, {
          ...(typeof flags['billing-mode'] === 'string' ? { billing_mode: flags['billing-mode'] as BillingMode } : {}),
          ...(typeof flags.tier === 'string' ? { tier: flags.tier as CloudTier } : {}),
          ...(typeof flags.topup === 'string' ? { topup_add_credits: Number(flags.topup) } : {}),
        });
        await store.settle();
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'commerce.configure',
          status: 'success',
          summary: `Configured entitlement -> ${ent.billing_mode} (${ent.tier}).`,
          facts: { billing_mode: ent.billing_mode, tier: ent.tier, revision: ent.revision },
          evidence: [owner],
          actions: [{ name: 'entitlement', command: 'pa commerce entitlement --json' }],
          data: { ...ent },
        };
      } else {
        const ent = commerce.getEntitlement(owner);
        envelope = {
          spec_version: '1.0',
          mode,
          command: 'commerce.entitlement.get',
          status: 'success',
          summary: `Entitlement: ${ent.billing_mode} (${ent.tier}), ledger=${ent.ledger_state}.`,
          facts: {
            billing_mode: ent.billing_mode,
            tier: ent.tier,
            ledger_state: ent.ledger_state,
            pro_packs: ent.quotas.pro_packs,
          },
          evidence: [owner],
          actions: [{ name: 'quote', command: 'pa commerce quote --operation image_compare_3 --lane off_peak --json' }],
          data: { ...ent },
        };
      }
    } else {
      throw new ControlPlaneApiError(400, 'unknown_command', `Unknown command "${group}".`, false, 'pa help');
    }

    return {
      exitCode: 0,
      stdout: renderCliEnvelope(envelope, showAll),
      stderr: '',
      envelope,
    };
  } catch (err) {
    const apiErr =
      err instanceof ControlPlaneApiError
        ? err
        : new ControlPlaneApiError(500, 'internal_error', err instanceof Error ? err.message : String(err));
    const errEnvelope: CliEnvelope = {
      spec_version: '1.0',
      mode,
      command: commandId,
      status: 'failed',
      error: {
        code: apiErr.code,
        message: apiErr.message,
        suggestion: apiErr.recovery ?? 'pa capabilities --json',
      },
    };
    const exitCode = apiErr.code === 'missing_argument' || apiErr.code.startsWith('unknown_') ? 2 : 1;
    return {
      exitCode,
      stdout: renderCliEnvelope(errEnvelope, showAll),
      stderr: '',
      envelope: errEnvelope,
    };
  }
}

if (import.meta.main) {
  const { exitCode, stdout, stderr } = await executeCliArgs(process.argv.slice(2));
  if (stdout) process.stdout.write(stdout + '\n');
  if (stderr) process.stderr.write(stderr + '\n');
  process.exit(exitCode);
}
