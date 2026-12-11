import type { channelStore } from '../channels/store.js';
import type { ProactiveStore } from '../proactive/store.js';
import type { RunOutboxRepository } from './ports.js';
import type { ReceiptGateOptions } from './receipt-gate.js';

/** All evidence is read from the owner's control-plane stores. */
export function controlPlaneVerifiers(outbox: Pick<RunOutboxRepository, 'read'>,
  channel: Pick<typeof channelStore, 'lookupFeishuReceiptAsync'>, gates: (owner: string) => Promise<ProactiveStore>): ReceiptGateOptions['verifiers'] {
  return {
    tool_receipt: async (run, lease) => {
      const entry = lease.evidence_ref && await outbox.read(lease.evidence_ref, run.owner_ref);
      return { exit_code: entry && entry.run_ref === run.run_ref && entry.command_ref === run.command_ref
        && entry.payload_digest === run.payload_digest && entry.status === 'acked' ? 0 : -1 };
    },
    api_assertion: async (run, lease) => {
      const record = lease.evidence_ref && await channel.lookupFeishuReceiptAsync(run.owner_ref, lease.evidence_ref);
      if (!record || record.digest !== run.payload_digest) return { exit_code: -1 };
      return { exit_code: record.result.status === 'sent' && record.result.receipt_digest === record.digest ? 0 : record.result.status === 'denied' ? 1 : -1 };
    },
    human_attestation: async (run, lease) => {
      const gate = lease.evidence_ref && (await gates(run.owner_ref)).checkpoints.get(lease.evidence_ref);
      if (!gate || gate.runId !== run.run_ref || gate.status !== 'resolved' || !gate.resolution) return { exit_code: -1 };
      return { exit_code: gate.resolution?.action === 'approve' ? 0 : gate.resolution?.action === 'reject' ? 1 : -1 };
    },
  };
}
