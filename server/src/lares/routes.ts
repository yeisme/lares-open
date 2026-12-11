import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import {
  hasForbiddenManifestKeyDeep,
  parseLaresMechanisms,
  parseLaresPersona,
  sealLaresBotDossier,
  verifyLaresBotDossier,
  type LaresBotDomain,
} from '../contracts/lares-bot.js';
import { getLaresPack, listLaresArchetypes, listLaresPacks } from './catalog.js';
import { LARES_BOT_DOMAINS } from '../contracts/lares-bot.js';

const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { 'access-control-allow-origin': '*' } });

export async function dispatchLaresRoutes(
  request: Request,
  url: URL,
  owner: string,
  control: ControlPlane,
): Promise<Response | undefined> {
  const p = url.pathname;
  const m = request.method;
  const locked = control.store.deviceLocked.get(owner) ?? false;
  const idempotencyKey = request.headers.get('idempotency-key') ?? undefined;

  const body = async (): Promise<Record<string, unknown>> => {
    const v: unknown = await request.json().catch(() => ({}));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  };

  if (m === 'GET' && p === '/v1/lares/catalog') {
    const domainRaw = url.searchParams.get('domain');
    const domain =
      domainRaw && (LARES_BOT_DOMAINS as readonly string[]).includes(domainRaw)
        ? (domainRaw as LaresBotDomain)
        : undefined;
    return json({
      schema: 'lares.catalog.v1',
      archetypes: listLaresArchetypes(domain),
      packs: listLaresPacks(),
    });
  }

  if (m === 'POST' && p === '/v1/lares/tryout') {
    const input = await body();
    const archetypeId = typeof input.archetype_id === 'string' ? input.archetype_id : 'chief_of_staff';
    const res = control.lares.tryoutSandbox(archetypeId, {
      prompt: typeof input.prompt === 'string' ? input.prompt : undefined,
      dialect: typeof input.dialect === 'string' ? (input.dialect as never) : undefined,
      spice_level: typeof input.spice_level === 'number' ? input.spice_level : undefined,
      realism_tier: typeof input.realism_tier === 'string' ? (input.realism_tier as never) : undefined,
    });
    return json(res);
  }

  const packMatch = p.match(/^\/v1\/lares\/packs\/([^/]+)\/adopt$/);
  if (packMatch && m === 'POST') {
    control.assertWritable();
    if (locked) {
      throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before adopting a pack.', false, 'unlock_device');
    }
    if (!idempotencyKey) {
      throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Adopting a pack requires an Idempotency-Key.');
    }
    const packId = decodeURIComponent(packMatch[1]!);
    const pack = getLaresPack(packId);
    if (!pack) throw new ControlPlaneApiError(404, 'not_found', `Unknown pack: ${packId}`);

    const scope = `${owner}:lares:adopt:${packId}:${idempotencyKey}`;
    const existing = control.store.mutationIdempotency.get(scope);
    if (existing) {
      return json({ replayed: true, ...(existing.result as Record<string, unknown>), snapshot: control.snapshot(owner) });
    }

    const installedBotRefs: string[] = [];
    for (const archId of pack.archetype_ids) {
      const created = control.createBot(
        owner,
        { display_name: archId, job: 'custom' },
        `pack:${packId}:${archId}:${idempotencyKey}`,
      );
      const dossier = control.lares.ensureDossier(owner, created.bot.bot_ref, { archetype_id: archId });
      control.updateBot(owner, created.bot.bot_ref, {
        display_name: dossier.display_name,
        role_summary: dossier.role_summary,
        appearance: dossier.appearance,
        avatar_hue: dossier.avatar_hue,
      });
      installedBotRefs.push(created.bot.bot_ref);
    }

    const out = { pack_id: pack.pack_id, installed_bot_refs: installedBotRefs };
    control.store.mutationIdempotency.set(scope, { digest: pack.manifest_digest, result: out });
    return json({ replayed: false, ...out, snapshot: control.snapshot(owner) }, 201);
  }

  const dossierMatch = p.match(/^\/v1\/bots\/([^/]+)\/dossier$/);
  if (dossierMatch) {
    const botRef = decodeURIComponent(dossierMatch[1]!);
    const bot = control.store.bots.get(botRef);
    if (!bot || bot.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', `Bot not found: ${botRef}`);
    }
    if (m === 'GET') {
      const dossier = control.lares.ensureDossier(owner, botRef, bot);
      return json({
        schema: 'lares.bot_dossier_view.v1',
        dossier,
        feeling: control.lares.getFeeling(owner, botRef, locked),
        memories: control.lares.listMemories(owner, botRef, locked),
        tombstones: control.lares.listTombstones(owner, botRef, locked),
        locked,
      });
    }
    if (m === 'PATCH') {
      control.assertWritable();
      if (locked) {
        throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before editing bot dossier.');
      }
      const input = await body();
      const badKey = hasForbiddenManifestKeyDeep(input);
      if (badKey) {
        throw new ControlPlaneApiError(400, 'invalid_argument', `Forbidden executable key in dossier patch: ${badKey}`);
      }
      const current = control.lares.ensureDossier(owner, botRef, bot);
      const rawPersona = input.persona && typeof input.persona === 'object' && !Array.isArray(input.persona)
        ? (input.persona as Record<string, unknown>)
        : undefined;
      const nextPersona = rawPersona
        ? parseLaresPersona({ ...current.persona, ...rawPersona })
        : current.persona;
      const rawMech = input.mechanisms && typeof input.mechanisms === 'object' && !Array.isArray(input.mechanisms)
        ? (input.mechanisms as Record<string, unknown>)
        : undefined;
      const mergedMech = rawMech
        ? {
            wake: { ...current.mechanisms.wake, ...(typeof rawMech.wake === 'object' && rawMech.wake ? rawMech.wake : {}) },
            delivery: { ...current.mechanisms.delivery, ...(typeof rawMech.delivery === 'object' && rawMech.delivery ? rawMech.delivery : {}) },
            memory: { ...current.mechanisms.memory, ...(typeof rawMech.memory === 'object' && rawMech.memory ? rawMech.memory : {}) },
            execution: { ...current.mechanisms.execution, ...(typeof rawMech.execution === 'object' && rawMech.execution ? rawMech.execution : {}) },
            group: { ...current.mechanisms.group, ...(typeof rawMech.group === 'object' && rawMech.group ? rawMech.group : {}) },
          }
        : current.mechanisms;
      const nextMechanisms = parseLaresMechanisms(mergedMech, nextPersona.realism_tier);

      const candidate = sealLaresBotDossier({
        ...current,
        display_name: typeof input.display_name === 'string' && input.display_name.trim() ? input.display_name.trim().slice(0, 80) : current.display_name,
        role_title: typeof input.role_title === 'string' && input.role_title.trim() ? input.role_title.trim().slice(0, 60) : current.role_title,
        role_summary: typeof input.role_summary === 'string' ? input.role_summary.trim().slice(0, 300) : current.role_summary,
        persona: nextPersona,
        mechanisms: nextMechanisms,
      });
      const verified = verifyLaresBotDossier(candidate);
      if (!verified.ok) {
        throw new ControlPlaneApiError(400, 'invalid_argument', verified.reason);
      }
      const saved = control.lares.setDossier(owner, botRef, verified.value);
      if (saved.display_name !== bot.display_name || saved.role_summary !== bot.role_summary) {
        control.updateBot(owner, botRef, { display_name: saved.display_name, role_summary: saved.role_summary });
      }
      return json({
        dossier: saved,
        feeling: control.lares.getFeeling(owner, botRef, locked),
        snapshot: control.snapshot(owner),
      });
    }
  }

  const feelingMatch = p.match(/^\/v1\/bots\/([^/]+)\/feeling$/);
  if (feelingMatch && m === 'GET') {
    const botRef = decodeURIComponent(feelingMatch[1]!);
    const bot = control.store.bots.get(botRef);
    if (!bot || bot.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', `Bot not found: ${botRef}`);
    return json(control.lares.getFeeling(owner, botRef, locked));
  }

  const memMatch = p.match(/^\/v1\/bots\/([^/]+)\/memories$/);
  if (memMatch) {
    const botRef = decodeURIComponent(memMatch[1]!);
    const bot = control.store.bots.get(botRef);
    if (!bot || bot.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', `Bot not found: ${botRef}`);
    if (m === 'GET') {
      return json({ memories: control.lares.listMemories(owner, botRef, locked), locked });
    }
    if (m === 'POST') {
      control.assertWritable();
      if (locked) throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked.');
      const input = await body();
      const res = control.lares.admitMemoryCandidate(owner, botRef, {
        topic: typeof input.topic === 'string' ? input.topic : 'general',
        text: typeof input.text === 'string' ? input.text : '',
        importance: typeof input.importance === 'number' ? input.importance : 0.7,
      });
      return json(res, res.status === 'written' ? 201 : 200);
    }
  }

  const tombMatch = p.match(/^\/v1\/bots\/([^/]+)\/memory-tombstones$/);
  if (tombMatch) {
    const botRef = decodeURIComponent(tombMatch[1]!);
    const bot = control.store.bots.get(botRef);
    if (!bot || bot.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', `Bot not found: ${botRef}`);
    if (m === 'GET') {
      return json({ tombstones: control.lares.listTombstones(owner, botRef, locked), locked });
    }
    if (m === 'POST') {
      control.assertWritable();
      if (locked) {
        throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before forgetting memories.');
      }
      if (!idempotencyKey) {
        throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Forgetting a memory requires an Idempotency-Key.');
      }
      const input = await body();
      const target = typeof input.memory_ref === 'string' && input.memory_ref.trim()
        ? input.memory_ref.trim()
        : typeof input.phrase === 'string'
          ? input.phrase.trim()
          : '';
      if (!target) {
        throw new ControlPlaneApiError(400, 'invalid_argument', 'memory_ref or phrase is required.');
      }
      const scope = `${owner}:lares:forget:${botRef}:${idempotencyKey}`;
      const existing = control.store.mutationIdempotency.get(scope);
      if (existing) {
        return json({ replayed: true, ...(existing.result as Record<string, unknown>) });
      }
      const tombstone = control.lares.forgetMemoryForever(owner, botRef, target);
      const out = {
        tombstone,
        tombstones: control.lares.listTombstones(owner, botRef, false),
        memories: control.lares.listMemories(owner, botRef, false),
      };
      control.store.mutationIdempotency.set(scope, { digest: tombstone.tombstone_ref, result: out });
      return json({ replayed: false, ...out }, 201);
    }
  }

  return undefined;
}
