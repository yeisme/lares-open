import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { canonicalJson } from '../../../packages/contracts/src/social-workos.js';
import { digestOf } from '../contracts/lares-bot.js';
import { RunKernelError } from './errors.js';
import { matchesRunOutputSchema, type ExecutionLease, type VerificationStrategy } from './types.js';
import type {
  AcceptanceCommand, AcceptanceResult, ExecutionReceipt, ReconcileEvidence, ReconcileOutcome, RunSnapshot, TransitionInput,
} from './types.js';
import type {
  AcceptanceRunner, ReconcileEvidenceRepository, ReconcilePort, ReceiptRepository, RunAuditPort, RunRepository,
  EvidenceVerifier, ExecutionLeasePort, WorktreeLeasePort,
} from './ports.js';

export type ExecutorReceiptClaim = { command_ref: string; payload_digest: string; exit_code?: number; receipt_ref?: string };
export type ReceiptGateInput = {
  owner_ref: string;
  run_ref: string;
  acceptance: AcceptanceCommand;
  claim?: ExecutorReceiptClaim;
  worktree_ref: string;
  timeout_ms?: number;
};

export type ExecutionVerificationInput = Omit<ReceiptGateInput, 'worktree_ref' | 'acceptance'> & {
  lease_ref: string;
  verification_strategy: VerificationStrategy;
  output?: unknown;
};

const now = () => new Date().toISOString();
const ref = (prefix: string) => prefix + '_' + randomUUID().replaceAll('-', '');

export class BunAcceptanceRunner implements AcceptanceRunner {
  async run(input: { command: AcceptanceCommand; cwd: string; timeout_ms?: number }): Promise<AcceptanceResult> {
    const started = Date.now();
    let proc: ReturnType<typeof Bun.spawn>;
    try { proc = Bun.spawn(input.command.argv, { cwd: input.cwd, env: { CI: '1', NO_COLOR: '1', PATH: globalThis.process.env.PATH ?? '' }, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' }); }
    catch (error) { return { exit_code: 127, stderr: String(error), duration_ms: Date.now() - started }; }
    let timed_out = false;
    const timer = setTimeout(() => { timed_out = true; proc.kill('SIGKILL'); }, input.timeout_ms ?? 120_000);
    const [stdout, stderr, exit_code] = await Promise.all([new Response(proc.stdout as ReadableStream).text(), new Response(proc.stderr as ReadableStream).text(), proc.exited]);
    clearTimeout(timer);
    return { exit_code: timed_out ? -1 : exit_code, stdout: stdout.slice(0, 32000), stderr: stderr.slice(0, 32000), duration_ms: Date.now() - started, timed_out };
  }
}

export type ReceiptGateOptions = {
  runs: RunRepository;
  receipts: ReceiptRepository;
  leases: WorktreeLeasePort;
  executionLeases?: ExecutionLeasePort;
  verifiers?: Partial<Record<'api_assertion' | 'human_attestation' | 'tool_receipt', EvidenceVerifier>>;
  runner?: AcceptanceRunner;
  audit?: RunAuditPort;
  evidence?: ReconcileEvidenceRepository;
  reconcile?: ReconcilePort;
  now?: () => string;
};

export class ReceiptGate {
  private readonly signingKey = generateKeyPairSync('ed25519');
  private readonly runner: AcceptanceRunner;
  private readonly clock: () => string;
  constructor(private readonly options: ReceiptGateOptions) { this.runner = options.runner ?? new BunAcceptanceRunner(); this.clock = options.now ?? now; }

  async verify(input: ReceiptGateInput | ExecutionVerificationInput): Promise<{ decision: 'accepted' | 'rejected' | 'reconcile_required'; run: RunSnapshot; receipt?: ExecutionReceipt; result: AcceptanceResult }> {
    const run = await this.requireRun(input.owner_ref, input.run_ref);
    if (run.status === 'unknown') throw new RunKernelError('reconcile_required');
    if (run.status !== 'running') throw new RunKernelError('invalid_transition', 'Only a running command can be verified.');
    if (run.command_ref !== input.claim?.command_ref || run.payload_digest !== input.claim?.payload_digest) throw new RunKernelError('revision_conflict', 'executor claim does not match the admitted command');
    const strategy = 'lease_ref' in input ? input.verification_strategy : 'worktree_command';
    const unknown = async (reason: string, result: AcceptanceResult = { exit_code: -1 }) => {
      await this.markUnknown(run, reason);
      return { decision: 'reconcile_required' as const, run: await this.requireRun(run.owner_ref, run.run_ref), result };
    };
    const active = (value: ExecutionLease | null) => value && value.owner_ref === run.owner_ref && value.lease_status === 'active'
      && value.active_writer_run_ref === run.run_ref && (value.expires_at === undefined || Date.parse(value.expires_at) > Date.parse(this.clock()))
      && (value.lease_kind !== 'host_worktree' || Boolean(value.local_dir));
    const lease = await this.readLease(input).catch(() => null);
    if (!lease || !active(lease)) return unknown('receipt_gate_lease_missing');
    if (strategy !== lease.verification_strategy) throw new RunKernelError('revision_conflict', 'Verification strategy differs from the lease.');
    const result = await this.measure(run, lease, input);
    if (result.timed_out || !Number.isSafeInteger(result.exit_code) || result.exit_code < 0) return unknown('receipt_gate_verification_unavailable', result);
    const currentLease = await this.readLease(input).catch(() => null);
    if (!active(currentLease) || currentLease?.revision !== lease.revision) return unknown('receipt_gate_lease_changed');
    const verification = result.exit_code === 0 ? 'passed' : 'failed';
    const acceptance_ref = lease.acceptance?.command ?? lease.evidence_ref ?? strategy;
    const receipt: ExecutionReceipt = {
      schema: 'assistant.execution_receipt.v1', receipt_ref: input.claim.receipt_ref ?? ref('rcpt'), owner_ref: run.owner_ref, run_ref: run.run_ref,
      command_ref: run.command_ref, payload_digest: run.payload_digest, acceptance_ref, verification,
      lease_kind: lease.lease_kind, verification_strategy: strategy, lease_ref: lease.lease_ref, lease_revision: lease.revision,
      digest: digestOf({ run, lease, result, output: 'output' in input ? input.output : undefined }),
      ...(lease.acceptance && { acceptance_command: lease.acceptance.command }), acceptance_exit_code: result.exit_code,
      ...(input.claim.exit_code !== undefined && { executor_claimed_exit_code: input.claim.exit_code }),
      ...(lease.lease_kind === 'host_worktree' && { worktree_ref: lease.lease_ref, worktree_revision: lease.revision }),
      run_revision: run.revision, created_at: this.clock(),
    };
    receipt.signature = { algorithm: 'Ed25519', public_key: this.signingKey.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
      value: sign(null, Buffer.from(canonicalJson(receipt)), this.signingKey.privateKey).toString('base64') };
    const transition: TransitionInput = { owner_ref: run.owner_ref, run_ref: run.run_ref, expected_revision: run.revision,
      event: { event_ref: ref('evt_receipt'), to: verification === 'passed' ? 'succeeded' : 'failed', receipt_ref: receipt.receipt_ref } };
    let next: RunSnapshot;
    if (this.options.receipts.settle) next = await this.options.receipts.settle(receipt, transition);
    else next = await this.options.runs.withTransaction(async tx => {
      const snapshot = await tx.transition(transition);
      await this.options.receipts.put(receipt);
      return snapshot;
    });
    await this.audit(input.owner_ref, input.run_ref, 'run.receipt_gate', { command_ref: run.command_ref, payload_digest: run.payload_digest, revision: run.revision, receipt_ref: receipt.receipt_ref, exit_code: result.exit_code, executor_claimed_exit_code: input.claim?.exit_code });
    return { decision: result.exit_code === 0 ? 'accepted' : 'rejected', run: next, receipt, result };
  }

  private async readLease(input: ReceiptGateInput | ExecutionVerificationInput): Promise<ExecutionLease | null> {
    if ('lease_ref' in input) {
      const lease = await this.options.executionLeases?.read(input.lease_ref, input.owner_ref);
      return lease?.lease_ref === input.lease_ref ? lease : null;
    }
    const lease = await this.options.leases.read(input.worktree_ref, input.owner_ref);
    if (!lease || lease.worktree_ref !== input.worktree_ref) return null;
    return { ...lease, lease_ref: lease.worktree_ref, lease_kind: 'host_worktree', verification_strategy: 'worktree_command', acceptance: input.acceptance };
  }

  private async measure(run: RunSnapshot, lease: ExecutionLease, input: ReceiptGateInput | ExecutionVerificationInput): Promise<AcceptanceResult> {
    const timeout_ms = input.timeout_ms ?? 120_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const verify = async () => {
      switch (lease.verification_strategy) {
        case 'worktree_command': {
          const cwd = lease.lease_kind === 'host_worktree' ? lease.local_dir : lease.lease_kind === 'artifact_sandbox' ? lease.sandbox_dir : undefined;
          if (!cwd || !lease.acceptance) return { exit_code: -1 };
          return this.runner.run({ command: lease.acceptance, cwd, timeout_ms });
        }
        case 'structured_output_schema':
          if (!lease.output_schema || !('output' in input)) return { exit_code: -1 };
          return { exit_code: matchesRunOutputSchema(lease.output_schema, input.output) ? 0 : 1 };
        default:
          return await this.options.verifiers?.[lease.verification_strategy]?.(run, lease) ?? { exit_code: -1 };
      }
    };
    try {
      if (!(timeout_ms > 0)) return { exit_code: -1, timed_out: true };
      return await Promise.race([verify(), new Promise<AcceptanceResult>(resolve => {
        timer = setTimeout(() => resolve({ exit_code: -1, timed_out: true }), timeout_ms);
      })]);
    } catch { return { exit_code: -1 }; }
    finally { clearTimeout(timer); }
  }

  async reconcile(owner_ref: string, run_ref: string, opaque_refs: string[] = []): Promise<{ outcome: ReconcileOutcome; run: RunSnapshot; evidence: ReconcileEvidence }> {
    const run = await this.requireRun(owner_ref, run_ref);
    if (run.status !== 'unknown') throw new RunKernelError('reconcile_required', 'only unknown runs can be reconciled');
    const reconciling = await this.options.runs.transition({ owner_ref, run_ref, expected_revision: run.revision, event: { event_ref: ref('evt_reconciling'), to: 'reconciling', reconcile: true } });
    const input = { owner_ref, run_ref, command_ref: run.command_ref, payload_digest: run.payload_digest, revision: run.revision, opaque_refs: [...opaque_refs] };
    const observation = await this.options.reconcile?.inspect(input).catch(() => null);
    const inspected = observation && observation.owner_ref === owner_ref && observation.run_ref === run_ref
      && observation.command_ref === run.command_ref && observation.payload_digest === run.payload_digest && observation.revision === run.revision
      ? observation : { ...input, outcome: 'insufficient' as const, reason: 'matching_reconcile_evidence_unavailable' };
    const evidence: ReconcileEvidence = { ...inspected, evidence_ref: ref('evidence'), created_at: this.clock() };
    await this.options.evidence?.append(evidence);
    const to = evidence.outcome === 'effect_confirmed' ? 'succeeded' : evidence.outcome === 'no_effect_proven' ? 'failed' : 'unknown';
    const next = await this.options.runs.transition({ owner_ref, run_ref, expected_revision: reconciling.revision, event: { event_ref: ref('evt_reconciled'), to, evidence_ref: evidence.evidence_ref, reconcile: true } });
    await this.audit(owner_ref, run_ref, 'run.reconciled', { outcome: evidence.outcome, evidence_ref: evidence.evidence_ref, command_ref: evidence.command_ref, payload_digest: evidence.payload_digest, revision: evidence.revision, opaque_refs: evidence.opaque_refs });
    return { outcome: evidence.outcome, run: next, evidence };
  }

  private async requireRun(owner_ref: string, run_ref: string) { const run = await this.options.runs.read(run_ref, owner_ref); if (!run) throw new RunKernelError('owner_not_found'); return run; }
  private async markUnknown(run: RunSnapshot, reason: string) { if (run.status === 'unknown') return; await this.options.runs.transition({ owner_ref: run.owner_ref, run_ref: run.run_ref, expected_revision: run.revision, event: { event_ref: ref('evt_unknown'), to: 'unknown', reason } }); await this.audit(run.owner_ref, run.run_ref, 'run.receipt_gate_unknown', { command_ref: run.command_ref, payload_digest: run.payload_digest, revision: run.revision, reason }); }
  private async audit(owner_ref: string, run_ref: string, action: string, detail: Record<string, unknown>) { await this.options.audit?.append({ audit_ref: ref('audit'), owner_ref, run_ref, action, detail, at: this.clock() }); }
}
