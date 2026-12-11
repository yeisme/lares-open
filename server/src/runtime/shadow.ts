import type { RuntimeKind } from './registry.js';

/**
 * Per-kind rollout guard for executor adapters. Shadow adapters may inspect and
 * map input, but must not spawn a provider process or execute a command.
 *
 * The switch is deliberately in-memory. The constructor snapshots the
 * PA_RUNTIME_SHADOW_<KIND> flags, while enable/rollback are the control-plane
 * mutation points used by a rollout. Unknown rows and evidence are append-only
 * across rollback; a rollback changes only which kind is enabled.
 */
export type ShadowUnknownRecord = {
  readonly row_ref: string;
  readonly evidence_ref: string;
  readonly state: 'unknown';
};

export type ShadowEvidence = {
  readonly evidence_ref: string;
  readonly kind: RuntimeKind;
  readonly detail: string;
};

export const shadowEnvName = (kind: RuntimeKind): string =>
  `PA_RUNTIME_SHADOW_${kind.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;

const enabledFlag = (value: string | undefined): boolean => value === '1' || value?.toLowerCase() === 'true';

export class RuntimeShadowSwitch {
  private readonly enabledKinds = new Set<RuntimeKind>();
  private readonly previousKinds = new Map<RuntimeKind, boolean>();
  private readonly unknownRows = new Map<string, ShadowUnknownRecord>();
  private readonly evidence = new Map<string, ShadowEvidence>();
  private activeKind?: RuntimeKind;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    for (const kind of [
      'pa_native', 'herdr_core', 'codex', 'claude_code', 'opencode',
      'gemini', 'dsh', 'acp_custom', 'cli_custom', 'fake',
    ] as RuntimeKind[]) {
      if (enabledFlag(env[shadowEnvName(kind)])) this.enabledKinds.add(kind);
    }
  }

  public isEnabled(kind: RuntimeKind): boolean { return this.enabledKinds.has(kind); }

  /** Enable observation for one kind without changing any other kind. */
  public enable(kind: RuntimeKind): void {
    if (!this.previousKinds.has(kind)) this.previousKinds.set(kind, this.isEnabled(kind));
    this.enabledKinds.add(kind);
    this.activeKind = kind;
  }

  public disable(kind: RuntimeKind): void {
    if (!this.previousKinds.has(kind)) this.previousKinds.set(kind, this.isEnabled(kind));
    this.enabledKinds.delete(kind);
    if (this.activeKind === kind) this.activeKind = undefined;
  }

  /** Restore the state captured before enable/disable; evidence is retained. */
  public rollback(kind: RuntimeKind): void {
    const previous = this.previousKinds.get(kind);
    if (previous === undefined) return;
    if (previous) this.enabledKinds.add(kind);
    else this.enabledKinds.delete(kind);
    this.previousKinds.delete(kind);
    if (this.activeKind === kind) this.activeKind = previous ? kind : undefined;
  }

  public active(): RuntimeKind | undefined { return this.activeKind; }

  public recordUnknown(kind: RuntimeKind, rowRef: string, evidenceRef: string): ShadowUnknownRecord {
    const row = { row_ref: rowRef, evidence_ref: evidenceRef, state: 'unknown' as const };
    this.unknownRows.set(`${kind}:${rowRef}`, row);
    return row;
  }

  public recordEvidence(kind: RuntimeKind, evidenceRef: string, detail: string): ShadowEvidence {
    const item = { evidence_ref: evidenceRef, kind, detail };
    this.evidence.set(`${kind}:${evidenceRef}`, item);
    return item;
  }

  public unknown(kind: RuntimeKind): ShadowUnknownRecord[] {
    return [...this.unknownRows.entries()]
      .filter(([key]) => key.startsWith(`${kind}:`))
      .map(([, row]) => ({ ...row }));
  }

  public evidenceFor(kind: RuntimeKind): ShadowEvidence[] {
    return [...this.evidence.entries()]
      .filter(([key]) => key.startsWith(`${kind}:`))
      .map(([, item]) => ({ ...item }));
  }
}

export const isRuntimeShadowEnabled = (kind: RuntimeKind, env: NodeJS.ProcessEnv = process.env): boolean =>
  enabledFlag(env[shadowEnvName(kind)]);
