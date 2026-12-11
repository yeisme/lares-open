import {afterAll, beforeAll, describe, expect, test} from 'bun:test';
import {ControlPlaneApiError, createSeededControlPlane, createServer, FakeHermesAdapter} from '../src/core.js';
import {MAX_ARTIFACT_BYTES, sniff} from '../src/artifacts.js';

const owner = 'yeisme';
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

/** 最小合法 GLB：12 字节头 + JSON 块（按 4 字节补齐） */
function glb(json: object = {asset: {version: '2.0'}}) {
  let text = JSON.stringify(json);
  while (text.length % 4) text += ' ';
  const body = new TextEncoder().encode(text);
  const out = new Uint8Array(12 + 8 + body.byteLength);
  const v = new DataView(out.buffer);
  out.set(new TextEncoder().encode('glTF'), 0);
  v.setUint32(4, 2, true);
  v.setUint32(8, out.byteLength, true);
  v.setUint32(12, body.byteLength, true);
  out.set(new TextEncoder().encode('JSON'), 16);
  out.set(body, 20);
  return out;
}
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 4, 0, 0, 0, 3, 8, 6, 0, 0, 0]);

describe('asset upload', () => {
  test('capabilities declare upload, chat attachments and model assets', () => {
    const caps = fresh().capabilities(owner);
    expect(caps.features.artifact_upload).toBe(true);
    expect(caps.features.chat_attachments).toBe(true);
    expect(caps.features.bot_model_asset).toBe(true);
    expect(caps.limits.max_message_attachments).toBe(12);
  });

  test('uploads a GLB as private model artifact; idempotent replay and conflict', async () => {
    const c = fresh();
    const bytes = glb();
    const a = c.uploadArtifact(owner, {bytes, mime: 'model/gltf-binary', title: '我的角色'}, 'up1');
    expect(a.replayed).toBe(false);
    expect(a.artifact).toMatchObject({kind: 'model', mime: 'model/gltf-binary', sensitivity: 'private', title: '我的角色', size_bytes: bytes.byteLength});
    const again = c.uploadArtifact(owner, {bytes, mime: 'model/gltf-binary', title: '我的角色'}, 'up1');
    expect(again.replayed).toBe(true);
    expect(again.artifact.artifact_ref).toBe(a.artifact.artifact_ref);
    expect(await errCode(() => c.uploadArtifact(owner, {bytes, mime: 'model/gltf-binary', title: '别的'}, 'up1'))).toBe('409:idempotency_conflict');
    expect(await errCode(() => c.uploadArtifact(owner, {bytes, mime: 'model/gltf-binary'}))).toBe('400:idempotency_key_required');
    const res = c.artifacts.content(owner, a.artifact.artifact_ref, false, null);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    expect(c.store.events.some((e) => e.event_type === 'artifact.created' && e.aggregate_ref === a.artifact.artifact_ref)).toBe(true);
  });

  test('rejects unknown MIME, wrong magic, bad GLB, empty and oversized bodies', async () => {
    const c = fresh();
    const up = (bytes: Uint8Array, mime: string, key: string) => errCode(() => c.uploadArtifact(owner, {bytes, mime}, key));
    expect(await up(PNG, 'application/x-msdownload', 'k1')).toBe('415:unsupported_media_type');
    expect(await up(PNG, 'model/gltf-binary', 'k2')).toBe('415:content_mismatch');
    const v1 = glb();
    new DataView(v1.buffer).setUint32(4, 1, true);
    expect(await up(v1, 'model/gltf-binary', 'k3')).toBe('415:content_mismatch');
    expect(await up(new Uint8Array(), 'image/png', 'k4')).toBe('400:invalid_argument');
    expect(await up(new Uint8Array(MAX_ARTIFACT_BYTES + 1), 'text/plain', 'k5')).toBe('413:artifact_too_large');
    expect(await up(new Uint8Array([0x61, 0, 0x62]), 'text/plain', 'k6')).toBe('415:content_mismatch');
    expect(sniff('image/png', PNG)).toBeUndefined();
    expect(c.uploadArtifact(owner, {bytes: PNG, mime: 'image/png'}, 'k7').artifact.preview).toMatchObject({width: 4, height: 3});
  });

  test('model_ref must be own kind=model artifact; clip bindings need a model', async () => {
    const c = fresh();
    const {bot} = c.createBot(owner, {display_name: '模型', job: 'inbox'}, 'mb1');
    const model = c.uploadArtifact(owner, {bytes: glb(), mime: 'model/gltf-binary'}, 'm1').artifact;
    const look = (over: Record<string, unknown>) => ({v: 1, body: {head: 'round', torso: 'capsule'}, palette: {hue: 10, accent_hue: 160}, face: {eyes: 'dots'}, ...over});
    const res = c.updateBot(owner, bot.bot_ref, {appearance: look({model_ref: model.artifact_ref, model_rig: {head: 'mixamorig:Head'}, bindings: {working: 'clip:Typing'}})}, '1');
    expect(res.bot.appearance).toMatchObject({model_ref: model.artifact_ref, model_rig: {head: 'mixamorig:Head'}, bindings: {working: 'clip:Typing'}});
    expect(await errCode(() => c.updateBot(owner, bot.bot_ref, {appearance: look({model_ref: 'art_seed_weekly_brief'})}, '2'))).toBe('400:invalid_argument');
    expect(await errCode(() => c.updateBot(owner, bot.bot_ref, {appearance: look({model_ref: 'art_nope'})}, '2'))).toBe('404:not_found');
    expect(await errCode(() => c.updateBot(owner, bot.bot_ref, {appearance: look({bindings: {working: 'clip:Typing'}})}, '2'))).toBe('400:invalid_argument');
    expect(await errCode(() => c.updateBot(owner, bot.bot_ref, {appearance: look({model_rig: {head: 'x'}})}, '2'))).toBe('400:invalid_argument');
    const other = createSeededControlPlane(new FakeHermesAdapter(), 'mallory');
    expect(await errCode(() => other.artifacts.require('mallory', model.artifact_ref))).toBe('404:not_found');
  });

  test('bot and team messages carry own attachments; digest covers refs', async () => {
    const c = fresh();
    const sent = c.sendBotMessage(owner, 'bot_hermes_steward', {body: '看看这份', attachments: ['art_seed_weekly_brief', 'art_seed_weekly_brief']}, 'att1');
    expect(sent.message.attachments).toEqual(['art_seed_weekly_brief']);
    expect(await errCode(() => c.sendBotMessage(owner, 'bot_hermes_steward', {body: '看看这份'}, 'att1'))).toBe('409:idempotency_conflict');
    expect(await errCode(() => c.sendBotMessage(owner, 'bot_hermes_steward', {body: 'x', attachments: ['art_missing']}, 'att2'))).toBe('404:not_found');
    expect(await errCode(() => c.sendBotMessage(owner, 'bot_hermes_steward', {body: 'x', attachments: 'art_seed_weekly_brief'}, 'att3'))).toBe('400:invalid_argument');
    const many = Array.from({length: 13}, (_, i) => `art_${i}`);
    expect(await errCode(() => c.sendBotMessage(owner, 'bot_hermes_steward', {body: 'x', attachments: many}, 'att4'))).toBe('400:invalid_argument');
    const team = c.snapshot(owner).agent_teams.find((t: {state: string}) => t.state === 'active') as {team_ref: string};
    const tm = c.sendTeamMessage(owner, team.team_ref, {body: '群里看', attachments: ['art_seed_standup']}, 'att5');
    expect(tm.message.attachments).toEqual(['art_seed_standup']);
  });

  test('fake reply cites the attached artifact', async () => {
    const c = fresh();
    c.fakeReplyDelayMs = 1;
    c.sendBotMessage(owner, 'bot_hermes_steward', {body: '按附件改', attachments: ['art_seed_weekly_brief']}, 'cite1');
    await Bun.sleep(30);
    const thread = c.listBotMessages(owner, 'bot_hermes_steward').messages as {author: {kind: string}; body: string}[];
    expect(thread.at(-1)!.author.kind).toBe('bot');
    expect(thread.at(-1)!.body).toContain('附带的「');
  });
});

describe('asset upload http', () => {
  let server: ReturnType<typeof createServer>;
  const control = fresh();
  beforeAll(() => {
    server = createServer(control, 0);
  });
  afterAll(() => server.stop());
  const call = (path: string, init: RequestInit = {}, user = owner) =>
    fetch('http://localhost:' + server.port + path, {...init, headers: {'x-user-ref': user, ...(init.headers ?? {})}});

  test('POST /v1/artifacts: 201 then 200 replay, title header, cross-user 404, 413 oversize', async () => {
    const bytes = glb();
    const init = {method: 'POST', body: bytes, headers: {'content-type': 'model/gltf-binary', 'idempotency-key': 'h1', 'x-artifact-title': encodeURIComponent('小猫 机器人')}};
    const first = await call('/v1/artifacts', init);
    expect(first.status).toBe(201);
    const {artifact} = (await first.json()) as {artifact: {artifact_ref: string; title: string; kind: string}};
    expect(artifact).toMatchObject({title: '小猫 机器人', kind: 'model'});
    expect((await call('/v1/artifacts', init)).status).toBe(200);
    expect((await call(`/v1/artifacts/${artifact.artifact_ref}/content`, {}, 'mallory')).status).toBe(404);
    const got = await call(`/v1/artifacts/${artifact.artifact_ref}/content`);
    expect(got.headers.get('content-type')).toBe('model/gltf-binary');
    const big = await call('/v1/artifacts', {method: 'POST', body: new Uint8Array(MAX_ARTIFACT_BYTES + 1), headers: {'content-type': 'text/plain', 'idempotency-key': 'h2'}});
    expect(big.status).toBe(413);
    const bad = await call('/v1/artifacts', {method: 'POST', body: 'hi', headers: {'content-type': 'application/zip', 'idempotency-key': 'h3'}});
    expect(bad.status).toBe(415);
  });

  test('message POST accepts attachments', async () => {
    const res = await call('/v1/bot-chats/bot_hermes_steward/messages', {
      method: 'POST',
      headers: {'content-type': 'application/json', 'idempotency-key': 'hm1'},
      body: JSON.stringify({body: '带附件', attachments: ['art_seed_weekly_brief']}),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as {message: {attachments: string[]}}).message.attachments).toEqual(['art_seed_weekly_brief']);
  });
});
