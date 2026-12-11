/** Public, process-local ACP facts. Pool keys and launch configuration stay private. */
export interface AcpSessionSnapshot {
  runtime_ref: string;
  thread_key: string;
  session_id: string;
  state: 'ready' | 'busy' | 'restarting';
  protocol_version: '1';
  capabilities: Record<string, boolean>;
  uptime_ms: number;
  last_update_at: string;
  turn_count: number;
  ephemeral: true;
}

/**
 * Bounded per-scope process/client pool for stdio runtimes (Codex / ACP).
 * Prevents concurrent bots or runs with distinct gatewayLaunch.token_ref values
 * from killing each other's shared child process.
 */
export interface PooledHandle {
  dispose(reason?: string): void;
}

interface PoolEntry<T extends PooledHandle> {
  key: string;
  handle: T;
  lastUsedAt: number;
}

export class SessionProcessPool<T extends PooledHandle> {
  private readonly entries = new Map<string, PoolEntry<T>>();
  private tick = 0;

  constructor(private readonly maxEntries = 8) {}

  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    entry.lastUsedAt = ++this.tick;
    return entry.handle;
  }

  set(key: string, handle: T): void {
    const prev = this.entries.get(key);
    if (prev && prev.handle !== handle) {
      prev.handle.dispose('replaced_in_pool');
    }
    this.entries.set(key, { key, handle, lastUsedAt: ++this.tick });
    this.evictIfNeeded(key);
  }

  delete(key: string, reason = 'evicted'): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    entry.handle.dispose(reason);
  }

  size(): number {
    return this.entries.size;
  }

  disposeAll(reason = 'pool_disposed'): void {
    for (const entry of this.entries.values()) {
      entry.handle.dispose(reason);
    }
    this.entries.clear();
  }

  private evictIfNeeded(keepKey: string): void {
    while (this.entries.size > this.maxEntries) {
      let oldest: PoolEntry<T> | undefined;
      for (const entry of this.entries.values()) {
        if (entry.key === keepKey) continue;
        if (!oldest || entry.lastUsedAt < oldest.lastUsedAt) oldest = entry;
      }
      if (!oldest) break;
      this.entries.delete(oldest.key);
      oldest.handle.dispose('pool_lru_evicted');
    }
  }
}
