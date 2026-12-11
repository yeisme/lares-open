import { eq } from 'drizzle-orm';
import { MemoryVaultService, PromptAppService, type MemoryDraft, type MemoryItem, type MemoryPatch, type PromptAppItem, type ToolingAuditLog } from '../tooling/index.js';
import { assistantMemories } from '../db/schema.js';
import { AssetAndMemoryService, assetActor, isHuman, missing } from '../assets-hub/asset-and-memory-service.js';
import { ControlPlaneApiError } from '../errors.js';

/** Retain the vault's wire format, secret scrubbing and If-Match behavior. */
export class OfficeMemoryFacade extends MemoryVaultService {
  readonly owners = new Map<string, string>();
  constructor(readonly governance: AssetAndMemoryService, audit: ToolingAuditLog) { super({ audit }); }

  override getMemory(owner: string, ref: string, locked = false) {
    if (this.owners.get(ref) !== owner) missing();
    return super.getMemory(owner, ref, locked);
  }
  override listMemories(owner: string, filter: Parameters<MemoryVaultService['listMemories']>[1] = {}) {
    return { memories: super.listMemories(owner, filter).memories.filter(m => this.owners.get(m.memory_ref) === owner) };
  }
  private record(owner: string, memory: MemoryItem) {
    this.owners.set(memory.memory_ref, owner);
    this.governance.publish(owner, memory.memory_ref, memory.redacted_preview, { ...memory }, memory.sensitivity !== 'public');
    return { memory };
  }
  private gated(owner: string) { return this.governance.mode(owner).enabled && !isHuman(assetActor.getStore()); }
  private propose(owner: string, candidate: MemoryItem, before?: MemoryItem) {
    this.governance.intercept(owner, candidate.memory_ref, before?.content ?? null, candidate.content, null,
      { office: candidate, revision: before?.revision ?? null });
  }
  override createMemory(owner: string, input: MemoryDraft, key?: string) {
    if (this.gated(owner)) this.propose(owner, new MemoryVaultService().createMemory(owner, input, key).memory);
    return this.record(owner, super.createMemory(owner, input, key).memory);
  }
  override patchMemory(owner: string, ref: string, patch: MemoryPatch, revision?: string | number) {
    const before = this.getMemory(owner, ref);
    if (this.gated(owner)) {
      const scratch = new MemoryVaultService();
      scratch.hydrateFromStorage([before]);
      this.propose(owner, scratch.patchMemory(owner, ref, patch, revision).memory, before);
    }
    return this.record(owner, super.patchMemory(owner, ref, patch, revision).memory);
  }
  override forgetMemory(owner: string, ref: string, revision?: string | number) {
    const before = this.getMemory(owner, ref);
    if (this.gated(owner)) {
      const scratch = new MemoryVaultService();
      scratch.hydrateFromStorage([before]);
      this.propose(owner, scratch.forgetMemory(owner, ref, revision).memory, before);
    }
    return this.record(owner, super.forgetMemory(owner, ref, revision).memory);
  }
  override extractFromTurn(owner: string, thread: string, text: string, incognito: boolean) {
    if (this.governance.mode(owner).enabled) {
      const candidates = new MemoryVaultService().extractFromTurn(owner, thread, text, incognito);
      for (const item of candidates.memories) assetActor.exit(() => this.propose(owner, item));
      return candidates;
    }
    const result = super.extractFromTurn(owner, thread, text, incognito);
    for (const item of result.memories) this.record(owner, item);
    return result;
  }
  commitProposal(owner: string, item: MemoryItem, revision: unknown, receipt: string) {
    const current = this.owners.has(item.memory_ref) ? this.getMemory(owner, item.memory_ref) : undefined;
    if ((current?.revision ?? null) !== revision) throw new ControlPlaneApiError(409, 'revision_conflict', 'The reviewed memory has changed.');
    const row = {
      memoryRef: item.memory_ref, ownerRef: owner, content: item.content, redactedPreview: item.redacted_preview,
      importance: Math.round(item.importance * 1000), durability: item.durability, source: item.source, state: item.state,
      tagsJson: item.tags, sensitivity: item.sensitivity, threadRef: item.thread_ref, revision: item.revision,
      createdAt: new Date(item.created_at), updatedAt: new Date(item.updated_at),
    };
    this.governance.publish(owner, item.memory_ref, item.redacted_preview, { ...item }, item.sensitivity !== 'public', {
      receipt, persist: tx => tx.insert(assistantMemories).values(row).onConflictDoUpdate({
        target: assistantMemories.memoryRef, set: row, setWhere: eq(assistantMemories.ownerRef, owner),
      }),
    });
    this.governance.afterCommit(() => {
      this.owners.set(item.memory_ref, owner);
      this.hydrateFromStorage([item]);
    });
  }
}

export class OfficePromptFacade extends PromptAppService {
  private defaultRef?: string;
  shareBuiltin(ref: string) { this.defaultRef = ref; }
  readonly owners = new Map<string, string>();
  constructor(private readonly governance: AssetAndMemoryService, audit: ToolingAuditLog) {
    super({ audit });
    this.setPersistHook(undefined, undefined);
  }
  override setPersistHook(put: ((owner: string, app: PromptAppItem) => void) | undefined, del: ((owner: string, ref: string) => void) | undefined) {
    super.setPersistHook((owner, app) => {
      this.owners.set(app.app_ref, owner);
      this.governance.publish(owner, app.app_ref, app.name, { ...app });
      put?.(owner, app);
    }, del);
  }
  override listPromptApps(owner: string) {
    return { apps: super.listPromptApps(owner).apps.filter(app => app.app_ref === this.defaultRef || this.owners.get(app.app_ref) === owner) };
  }
  override getPromptApp(owner: string, ref: string) {
    if (ref !== this.defaultRef && this.owners.get(ref) !== owner) missing();
    return super.getPromptApp(owner, ref);
  }
  override patchPromptApp(...args: Parameters<PromptAppService['patchPromptApp']>) {
    if (this.owners.get(args[1]) !== args[0]) missing();
    const result = super.patchPromptApp(...args);
    if (args[1] === this.defaultRef) this.defaultRef = undefined;
    return result;
  }
  override deletePromptApp(...args: Parameters<PromptAppService['deletePromptApp']>) {
    if (this.owners.get(args[1]) !== args[0]) missing();
    return super.deletePromptApp(...args);
  }
}
