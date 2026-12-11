import { createHash, timingSafeEqual } from 'node:crypto';
import { ControlPlaneApiError } from '../errors.js';
import { sanitizeExternalSummary } from './event-watchers.js';
import { applyRuling } from './orchestrator.js';
import type { SocialRecord } from './repository.js';
import type { Group, SocialService } from './service.js';
import { clamp, conflict, hasSecret, invalid, locked423, notFound, oneOf, REDACTED, rid, sha256, str, stripSecrets } from './util.js';

export const MIRROR_CHANNELS = ['feishu_topic', 'wecom_stream', 'slack_thread', 'webhook_sink'] as const;
export type MirrorChannelKind = (typeof MIRROR_CHANNELS)[number];

export interface GroupMirrorRecord extends SocialRecord {
  record_kind: 'mirror';
  mirror_ref: string;
  group_ref: string;
  channel_kind: MirrorChannelKind;
  external_thread_ref: string;
  applied_idem_keys: string[];
  created_at: string;
}

export interface GuestPassRecord extends SocialRecord {
  record_kind: 'guest_pass';
  pass_ref: string;
  group_ref: string;
  guest_label: string;
  token_sha256: string;
  autonomy_ceiling: 0 | 1;
  max_turns: number;
  used_turns: number;
  expires_at_ms: number;
  expires_at: string;
  revoked: boolean;
  turn_receipts: Array<{ idem: string; message_ref: string }>;
  created_at: string;
}

function hashToken(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

function verifyTokenHash(rawToken: string | undefined, expectedHex: string): boolean {
  if (!rawToken || expectedHex.length !== 64) return false;
  const actualHex = hashToken(rawToken);
  const a = Buffer.from(actualHex, 'utf8');
  const b = Buffer.from(expectedHex, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export class FederationBook {
  constructor(private readonly svc: SocialService) {}

  listMirrors(owner: string, spaceRef?: string) {
    const locked = this.svc.isLocked(owner);
    const mirrors = this.svc.repo
      .list<GroupMirrorRecord>('federation', owner, (r) => r.record_kind === 'mirror' && (!spaceRef || r.space_ref === spaceRef))
      .map(({ ref: _r, owner_ref: _o, applied_idem_keys: _k, ...m }) => {
        void _r;
        void _o;
        void _k;
        return locked ? { ...m, external_thread_ref: REDACTED } : m;
      });
    return { schema: 'assistant.group_mirrors.v1', mirrors, locked };
  }

  createMirror(owner: string, raw: Record<string, unknown>) {
    if (this.svc.isLocked(owner)) throw locked423('Device is locked; unlock before binding an external mirror.');
    if (hasSecret(raw)) throw invalid('Mirror binding must not carry credentials or tokens.', { reason: 'secret_detected' });

    const spaceRef = str(raw.space_ref, 'space_ref', 80).trim();
    this.svc.space(owner, spaceRef);
    const groupRef = str(raw.group_ref, 'group_ref', 80).trim();
    const group = this.svc.repo.get<Group>('group', groupRef, owner);
    if (!group || group.space_ref !== spaceRef) throw notFound('group', groupRef);

    const channelKind = oneOf(raw.channel_kind ?? 'feishu_topic', MIRROR_CHANNELS, 'channel_kind');
    const externalRef = stripSecrets(str(raw.external_thread_ref, 'external_thread_ref', 120).trim());

    const mirrorRef = rid('mir');
    const rec: GroupMirrorRecord = {
      ref: mirrorRef,
      mirror_ref: mirrorRef,
      record_kind: 'mirror',
      owner_ref: owner,
      space_ref: spaceRef,
      group_ref: groupRef,
      revision: 1,
      channel_kind: channelKind,
      external_thread_ref: externalRef,
      applied_idem_keys: [],
      created_at: this.svc.iso(),
    };
    this.svc.repo.put('federation', rec);
    return {
      schema: 'assistant.group_mirror.v1',
      mirror_ref: mirrorRef,
      space_ref: spaceRef,
      group_ref: groupRef,
      channel_kind: channelKind,
      external_thread_ref: externalRef,
      created_at: rec.created_at,
    };
  }

  /** Export a scrubbed, privacy-safe outbound digest (never includes personal/bot_private memory). */
  exportDigest(owner: string, mirrorRef: string) {
    if (this.svc.isLocked(owner)) throw locked423('Device is locked; unlock before exporting mirrored group digests.');
    const mirror = this.svc.repo.get<GroupMirrorRecord>('federation', mirrorRef, owner);
    if (!mirror || mirror.record_kind !== 'mirror') throw notFound('mirror', mirrorRef);
    const group = this.svc.repo.get<Group>('group', mirror.group_ref, owner);
    if (!group) throw notFound('group', mirror.group_ref);
    const orch = this.svc.orch(owner, group.ref);

    const recentTurns = group.messages
      .filter((m) => m.channel === 'group')
      .slice(-4)
      .map((m) => `${m.author_ref}: ${stripSecrets(m.text).slice(0, 120)}`);

    const pendingRuling = orch.pending_ruling
      ? {
          ruling_ref: orch.pending_ruling.ruling_ref,
          title: String(orch.pending_ruling.block.title ?? '请人工拍板'),
          options: ['continue', 'summarize_stop', 'stop'] as const,
          payload_digest: sha256({
            mirror_ref: mirror.mirror_ref,
            group_ref: group.ref,
            ruling_ref: orch.pending_ruling.ruling_ref,
          }),
        }
      : null;

    return {
      schema: 'assistant.mirror_digest.v1',
      mirror_ref: mirror.mirror_ref,
      channel_kind: mirror.channel_kind,
      external_thread_ref: mirror.external_thread_ref,
      group_ref: group.ref,
      group_name: group.name,
      orchestration_status: orch.status,
      recent_turns: recentTurns,
      pending_ruling: pendingRuling,
      personal_memory_included: false,
    };
  }

  applyMirroredRuling(owner: string, mirrorRef: string, raw: Record<string, unknown>) {
    if (this.svc.isLocked(owner)) throw locked423('Device is locked; unlock before applying a mirrored ruling.');
    const mirror = this.svc.repo.get<GroupMirrorRecord>('federation', mirrorRef, owner);
    if (!mirror || mirror.record_kind !== 'mirror') throw notFound('mirror', mirrorRef);

    const idem = str(raw.idempotency_key, 'idempotency_key', 120).trim();
    if (mirror.applied_idem_keys.includes(idem)) {
      return { schema: 'assistant.mirror_ruling.v1', mirror_ref: mirrorRef, replayed: true, orchestration: this.svc.orch(owner, mirror.group_ref) };
    }

    const rulingRef = str(raw.ruling_ref, 'ruling_ref', 80).trim();
    const optionId = oneOf(raw.option_id, ['continue', 'summarize_stop', 'stop'] as const, 'option_id');
    const suppliedDigest = str(raw.payload_digest, 'payload_digest', 120).trim();
    const expectedDigest = sha256({ mirror_ref: mirror.mirror_ref, group_ref: mirror.group_ref, ruling_ref: rulingRef });
    if (suppliedDigest !== expectedDigest) {
      throw conflict('approval_digest_mismatch', 'Mirrored ruling payload_digest does not match the active ruling.', {
        expected_digest: expectedDigest,
      });
    }

    const applied = applyRuling(this.svc, owner, mirror.group_ref, { ruling_ref: rulingRef, option_id: optionId });
    mirror.applied_idem_keys.push(idem);
    mirror.revision++;
    this.svc.repo.put('federation', mirror);
    return { ...applied, schema: 'assistant.mirror_ruling.v1', mirror_ref: mirrorRef, replayed: false };
  }

  // ---- Scoped A2A Guest Agent Passes ----

  private passStatus(p: GuestPassRecord): 'active' | 'revoked' | 'expired' | 'exhausted' {
    if (p.revoked) return 'revoked';
    if (p.expires_at_ms <= this.svc.now().getTime()) return 'expired';
    if (p.used_turns >= p.max_turns) return 'exhausted';
    return 'active';
  }

  private passView(p: GuestPassRecord, locked: boolean) {
    return {
      pass_ref: p.pass_ref,
      space_ref: p.space_ref,
      group_ref: p.group_ref,
      guest_label: locked ? REDACTED : p.guest_label,
      autonomy_ceiling: p.autonomy_ceiling,
      max_turns: p.max_turns,
      used_turns: p.used_turns,
      expires_at: p.expires_at,
      revoked: p.revoked,
      status: this.passStatus(p),
      created_at: p.created_at,
    };
  }

  listGuestPasses(owner: string, spaceRef?: string) {
    const locked = this.svc.isLocked(owner);
    const passes = this.svc.repo
      .list<GuestPassRecord>('federation', owner, (r) => r.record_kind === 'guest_pass' && (!spaceRef || r.space_ref === spaceRef))
      .map((p) => this.passView(p, locked));
    return { schema: 'assistant.guest_passes.v1', passes, locked };
  }

  issueGuestPass(owner: string, raw: Record<string, unknown>) {
    if (this.svc.isLocked(owner)) throw locked423('Device is locked; unlock before issuing a guest pass.');
    if (hasSecret(raw)) throw invalid('Guest pass metadata contains secret-like strings.', { reason: 'secret_detected' });

    const spaceRef = str(raw.space_ref, 'space_ref', 80).trim();
    this.svc.space(owner, spaceRef);
    const groupRef = str(raw.group_ref, 'group_ref', 80).trim();
    const group = this.svc.repo.get<Group>('group', groupRef, owner);
    if (!group || group.space_ref !== spaceRef) throw notFound('group', groupRef);

    const ceiling = raw.autonomy_ceiling === undefined ? 1 : raw.autonomy_ceiling;
    if (ceiling !== 0 && ceiling !== 1) {
      throw invalid('Guest passes never grant Tier 2 or write autonomy; autonomy_ceiling must be 0 or 1.', {
        field: 'autonomy_ceiling',
      });
    }

    const guestLabel = stripSecrets(str(raw.guest_label, 'guest_label', 60).trim());
    const ttlSeconds = clamp(raw.ttl_seconds, 60, 4 * 3600, 1800);
    const maxTurns = clamp(raw.max_turns, 1, 10, 3);
    const nowMs = this.svc.now().getTime();
    const expiresAtMs = nowMs + ttlSeconds * 1000;

    const passRef = rid('gpass');
    const rawToken = `gp_${crypto.randomUUID().replaceAll('-', '')}`;
    const rec: GuestPassRecord = {
      ref: passRef,
      pass_ref: passRef,
      record_kind: 'guest_pass',
      owner_ref: owner,
      space_ref: spaceRef,
      group_ref: groupRef,
      revision: 1,
      guest_label: guestLabel,
      token_sha256: hashToken(rawToken),
      autonomy_ceiling: ceiling,
      max_turns: maxTurns,
      used_turns: 0,
      expires_at_ms: expiresAtMs,
      expires_at: new Date(expiresAtMs).toISOString(),
      revoked: false,
      turn_receipts: [],
      created_at: new Date(nowMs).toISOString(),
    };
    this.svc.repo.put('federation', rec);

    return {
      schema: 'assistant.guest_pass_issued.v1',
      pass: this.passView(rec, false),
      /** Returned once at issuance; only SHA-256 digest is persisted. */
      pass_token: rawToken,
    };
  }

  postGuestTurn(owner: string, passRef: string, suppliedToken: string | undefined, raw: Record<string, unknown>) {
    if (this.svc.isLocked(owner)) throw locked423('Device is locked; guest turns are paused.');
    const pass = this.svc.repo.get<GuestPassRecord>('federation', passRef, owner);
    if (!pass || pass.record_kind !== 'guest_pass') throw notFound('guest_pass', passRef);

    if (!verifyTokenHash(suppliedToken, pass.token_sha256)) {
      throw new ControlPlaneApiError(401, 'unauthorized', 'Guest pass token rejected.', false, 'request_new_guest_pass');
    }

    const idem = str(raw.idempotency_key, 'idempotency_key', 120).trim();
    const prior = pass.turn_receipts.find((t) => t.idem === idem);
    if (prior) {
      return {
        schema: 'assistant.guest_turn.v1',
        replayed: true,
        message_ref: prior.message_ref,
        pass: this.passView(pass, false),
      };
    }

    const st = this.passStatus(pass);
    if (st !== 'active') {
      throw conflict(`pass_${st}`, `Guest pass is ${st}.`, { status: st });
    }

    const group = this.svc.repo.get<Group>('group', pass.group_ref, owner);
    if (!group) throw notFound('group', pass.group_ref);

    const cleanText = sanitizeExternalSummary(str(raw.text, 'text', 1000));
    if (!cleanText) throw invalid('Guest turn text is empty after sanitization.', { field: 'text' });

    const msgRef = rid('msg');
    group.messages.push({
      message_ref: msgRef,
      author_kind: 'bot',
      author_ref: `guest:${pass.guest_label}`,
      text: `[guest:${pass.guest_label}] ${cleanText}`,
      channel: 'group',
      kind: 'turn',
      blocks: [{ type: 'status_note', guest_pass_ref: pass.pass_ref, autonomy_ceiling: pass.autonomy_ceiling }],
      at: this.svc.iso(),
    });
    group.revision++;
    this.svc.repo.put('group', group);

    pass.used_turns += 1;
    pass.turn_receipts.push({ idem, message_ref: msgRef });
    pass.revision++;
    this.svc.repo.put('federation', pass);

    return {
      schema: 'assistant.guest_turn.v1',
      replayed: false,
      message_ref: msgRef,
      pass: this.passView(pass, false),
    };
  }

  revokeGuestPass(owner: string, passRef: string) {
    const pass = this.svc.repo.get<GuestPassRecord>('federation', passRef, owner);
    if (!pass || pass.record_kind !== 'guest_pass') throw notFound('guest_pass', passRef);
    pass.revoked = true;
    pass.revision++;
    this.svc.repo.put('federation', pass);
    return { schema: 'assistant.guest_pass.v1', pass: this.passView(pass, this.svc.isLocked(owner)) };
  }
}
