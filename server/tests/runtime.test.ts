import {afterAll, beforeAll, describe, expect, test} from 'bun:test';
import {ControlPlaneApiError, createSeededControlPlane, FakeHermesAdapter} from '../src/core.js';
import {CodexRuntime} from '../src/runtime/codex.js';
import {CONTROL_PLANE_COMMANDS} from '../src/runtime/registry.js';

const owner = 'yeisme';
const prevMode = process.env.HERMES_MODE;
beforeAll(() => {
  process.env.HERMES_MODE = 'fake';
});
afterAll(() => {
  if (prevMode === undefined) delete process.env.HERMES_MODE;
  else process.env.HERMES_MODE = prevMode;
});
const fresh = () => {
  const control = createSeededControlPlane(new FakeHermesAdapter(), owner);
  control.fakeReplyDelayMs = null;
  control.artifacts.stepDelayMs = null;
  return control;
};
const errCode = async (fn: () => unknown) => {
  try {
    await fn();
  } catch (err) {
    return `${(err as ControlPlaneApiError).status}:${(err as ControlPlaneApiError).code}`;
  }
  return 'no_error';
};

describe('assistant.runtime.v1', () => {
  test('lists every runtime with an explicit state and capabilities flags', () => {
    const c = fresh();
    const runtimes = c.listRuntimes();
    expect(runtimes.map((r) => r.runtime_ref).sort()).toEqual([
      'rt_claude_code',
      'rt_codex',
      'rt_dsh',
      'rt_fake',
      'rt_gemini',
      'rt_herdr_core',
      'rt_opencode',
      'rt_pa_native',
    ]);
    expect(runtimes.find((r) => r.runtime_ref === 'rt_fake')!.state).toBe('ready');
    expect(runtimes.find((r) => r.runtime_ref === 'rt_herdr_core')!.available_commands.length).toBeGreaterThan(0);
    const caps = c.capabilities(owner);
    expect(caps.features).toMatchObject({runtimes: true, slash_commands: true, todos: true, connectors: true});
    expect((caps.features as Record<string, unknown>).hermes_adapter).toBeUndefined();
    expect((caps.runtime as Record<string, unknown>).hermes_readiness).toBeUndefined();
  });

  test('codex stays disabled unless PA_RUNTIME_CODEX=1 and lists no commands', () => {
    const codex = new CodexRuntime(false);
    const item = codex.probe();
    expect(['disabled', 'not_installed']).toContain(item.state);
    expect(item.available_commands).toEqual([]);
  });

  test('thread commands merge control-plane and runtime commands without duplicates', () => {
    const c = fresh();
    const {runtime_ref, commands} = c.listThreadCommands(owner, 'bot:bot_hermes_steward');
    expect(runtime_ref).toBe('rt_fake');
    const names = commands.map((x) => x.name);
    expect(names.slice(0, CONTROL_PLANE_COMMANDS.length)).toEqual(CONTROL_PLANE_COMMANDS.map((x) => x.name));
    expect(names).toContain('mode');
    expect(new Set(names).size).toBe(names.length);
    expect(commands.find((x) => x.name === 'stop-all')!.danger).toBe(true);
  });

  test('unknown thread or bot of another owner is not found', async () => {
    const c = fresh();
    expect(await errCode(() => c.listThreadCommands('someone_else', 'bot:bot_hermes_steward'))).toBe('404:invalid_argument');
    expect(await errCode(() => c.listThreadCommands(owner, 'room:x'))).toBe('400:invalid_argument');
  });

  test('commands require an idempotency key; unknown and client commands are rejected', async () => {
    const c = fresh();
    expect(await errCode(() => c.runChatCommand(owner, 'bot:bot_hermes_steward', {name: 'status'}))).toBe('400:idempotency_key_required');
    const unknown = await c.runChatCommand(owner, 'bot:bot_hermes_steward', {name: 'nope'}, 'k1');
    expect('outcome' in unknown && unknown.outcome.status).toBe('rejected');
    const client = await c.runChatCommand(owner, 'bot:bot_hermes_steward', {name: '/help'}, 'k2');
    expect('outcome' in client && client.outcome.status).toBe('rejected');
  });

  test('runtime commands run on the thread runtime and post a command message', async () => {
    const c = fresh();
    const r = await c.runChatCommand(owner, 'bot:bot_hermes_steward', {name: 'mode', args: 'plan'}, 'k3');
    expect('outcome' in r && r.outcome.status).toBe('done');
    const last = c.listBotMessages(owner, 'bot_hermes_steward').messages.at(-1)!;
    expect(last.kind).toBe('command');
    expect(last.command).toMatchObject({name: 'mode', args: 'plan', status: 'done'});
    const bad = await c.runChatCommand(owner, 'bot:bot_hermes_steward', {name: 'mode', args: 'yolo'}, 'k4');
    expect('outcome' in bad && bad.outcome.status).toBe('rejected');
  });

  test('replaying the same key returns the same result; a different payload conflicts', async () => {
    const c = fresh();
    const a = await c.runChatCommand(owner, 'bot:bot_hermes_steward', {name: 'status'}, 'k5');
    const b = await c.runChatCommand(owner, 'bot:bot_hermes_steward', {name: 'status'}, 'k5');
    expect(b.replayed).toBe(true);
    const ref = (x: typeof a) => ('outcome' in x ? x.message.message_ref : '');
    expect(ref(b)).toBe(ref(a));
    expect(await errCode(() => c.runChatCommand(owner, 'bot:bot_hermes_steward', {name: 'artifacts'}, 'k5'))).toBe('409:idempotency_conflict');
  });

  test('/todo creates a todo assigned to the thread', async () => {
    const c = fresh();
    await c.runChatCommand(owner, 'team:team_daily_steward', {name: 'todo', args: '准备周五演示'}, 'k6');
    const todo = c.todos.list(owner).find((t) => t.title === '准备周五演示')!;
    expect(todo.assignee).toEqual({kind: 'team', ref: 'team_daily_steward'});
    const missing = await c.runChatCommand(owner, 'team:team_daily_steward', {name: 'todo'}, 'k7');
    expect('outcome' in missing && missing.outcome.status).toBe('rejected');
  });

  test('/dispatch on a bot starts a run and never completes the goal', async () => {
    const c = fresh();
    const r = await c.runChatCommand(owner, 'bot:bot_pinax_archivist', {name: 'dispatch', args: '整理归档'}, 'k8');
    expect('outcome' in r && r.outcome.status).toBe('accepted');
    const runRef = 'outcome' in r ? r.outcome.run_ref! : '';
    const run = c.store.runs.get(runRef)!;
    expect(run.bot_ref).toBe('bot_pinax_archivist');
    expect(c.store.goals.get(run.goal_ref)!.status).toBe('active');
  });

  test('danger commands need the server-issued confirm digest', async () => {
    const c = fresh();
    const first = await c.runChatCommand(owner, 'bot:bot_hermes_steward', {name: 'stop-all'}, 'k9');
    expect('status' in first && first.status).toBe('needs_confirmation');
    const digest = 'confirm_digest' in first ? first.confirm_digest : '';
    const wrong = await c.runChatCommand(owner, 'bot:bot_hermes_steward', {name: 'stop-all', confirm_digest: 'x'}, 'k10');
    expect('status' in wrong && wrong.status).toBe('needs_confirmation');
    const ok = await c.runChatCommand(owner, 'bot:bot_hermes_steward', {name: 'stop-all', confirm_digest: digest}, 'k11');
    expect('outcome' in ok && ['done', 'unknown']).toContain('outcome' in ok ? ok.outcome.status : '');
  });

  test('fake runtime replies to messages; removed Hermes refs fail closed', async () => {
    const c = fresh();
    c.fakeReplyDelayMs = 0;
    c.sendBotMessage(owner, 'bot_hermes_steward', {body: '你好'}, 'm1');
    await c.flushReplies();
    expect(c.listBotMessages(owner, 'bot_hermes_steward').messages.at(-1)!.author.kind).toBe('bot');
    const real = fresh();
    const bot = real.store.bots.get('bot_hermes_steward')!;
    expect(await errCode(() => real.updateBot(owner, bot.bot_ref, {runtime_ref: 'rt_hermes'}, String(bot.revision ?? 1)))).toBe('400:invalid_argument');
  });

  test('bot runtime_ref is validated on update', async () => {
    const c = fresh();
    const bot = c.store.bots.get('bot_hermes_steward')!;
    expect(await errCode(() => c.updateBot(owner, bot.bot_ref, {runtime_ref: 'rt_nope'}, String(bot.revision ?? 1)))).toBe('400:invalid_argument');
  });
});
