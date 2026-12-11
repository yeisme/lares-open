import { createHmac, randomBytes } from 'node:crypto';
import { denied, equalSecret } from './connector-types.js';
import type { ControlPlane } from '../core.js';
import type { ConnectorRows } from './connector-store.js';

export interface CardContext {
  connector_id: string;
  thread: string;
  actor: string;
  binding_digest?: string;
}
export interface ApprovalCard extends CardContext {
  id: string;
  ref: string;
  expires: number;
  revision?: number;
  expected_digest?: string;
  expected_revision?: number;
}
type Action = 'approve' | 'deny';

function token(secret: string, card: ApprovalCard, action: Action) {
  const prefix = action + '.' + card.id;
  // Fits Telegram's 64-byte callback_data limit. The opaque ID addresses the
  // original audience and approval snapshot in the owner-scoped store.
  const signature = createHmac('sha256', secret).update(prefix).digest().subarray(0, 16).toString('base64url');
  return prefix + '.' + signature;
}

export async function issueCard(rows: ConnectorRows, secret: string, input: Omit<ApprovalCard, 'id' | 'expires'>, now: number) {
  if (!secret || !input.actor || !input.thread) throw denied();
  const card = { ...input, id: randomBytes(16).toString('base64url'), expires: now + 300_000 };
  await rows.pruneCards(now);
  await rows.put('card', card);
  return { approve: token(secret, card, 'approve'), deny: token(secret, card, 'deny'), expires_at: new Date(card.expires).toISOString() };
}

// Call under ConnectorStore.write, then commit BEFORE invoking the decision.
export async function consumeCard(rows: ConnectorRows, secret: string, context: CardContext, value: string, now: number) {
  const match = /^(approve|deny)\.([\w-]{22})\.[\w-]{22}$/.exec(value);
  if (!secret || !match) throw denied();
  const action = match[1] as Action;
  const card = await rows.get('card', match[2]);
  if (!card || card.expires <= now || card.connector_id !== context.connector_id ||
      card.binding_digest !== context.binding_digest || card.thread !== context.thread || card.actor !== context.actor || !equalSecret(token(secret, card, action), value)) throw denied();
  await rows.remove('card', card.id);
  return { card, action };
}

export function approvalGuards(control: ControlPlane, owner: string, approvalRef: string): { expected_digest?: string; expected_revision?: number } {
  const info = control.approvalGuardPreview(owner, approvalRef);
  if (info) {
    return { expected_digest: info.payload_digest, expected_revision: info.intent_revision };
  }
  for (let i = control.store.events.length - 1; i >= 0; i--) {
    const ev = control.store.events[i]!;
    if (
      ev.event_type === 'approval.created' &&
      ev.aggregate_ref === approvalRef &&
      ev.correlation.owner_ref === owner
    ) {
      const digest = typeof ev.data.payload_digest === 'string' ? ev.data.payload_digest : undefined;
      const rev = typeof ev.data.intent_revision === 'number' ? ev.data.intent_revision : undefined;
      return {
        ...(digest ? { expected_digest: digest } : {}),
        ...(rev !== undefined ? { expected_revision: rev } : {}),
      };
    }
  }
  return {};
}
