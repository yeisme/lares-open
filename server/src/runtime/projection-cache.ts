/**
 * Small in-process cache primitives for read-only projections.
 *
 * A projection entry is always tied to an owner and the version from which it
 * was derived. Invalidation is generation based, so an older asynchronous
 * computation can never publish after a write.
 */

export const DEFAULT_PROJECTION_TTL_MS = 10 * 60 * 1000;

export type ProjectionVersion = string | number;

export interface ProjectionCacheKey {
  readonly owner: string;
  readonly projection: string;
  readonly projection_version: ProjectionVersion;
  /** Optional discriminator for arguments such as filters or pagination. */
  readonly key?: string;
}

export interface ProjectionValue<T> {
  readonly value: T;
  readonly projection_version: ProjectionVersion;
}

export interface ProjectionCacheEntry<T> extends ProjectionValue<T> {
  readonly owner: string;
  readonly projection: string;
  readonly key?: string;
}

export interface ProjectionCacheOptions {
  readonly maxEntries?: number;
}

export interface ProjectionCacheStats {
  readonly size: number;
  readonly maxEntries: number;
  readonly hits: number;
  readonly misses: number;
  readonly evictions: number;
}

export class ProjectionComputationStaleError extends Error {
  public constructor() {
    super("projection computation was invalidated before it completed");
    this.name = "ProjectionComputationStaleError";
  }
}

function validateKey(key: ProjectionCacheKey): void {
  if (!key.owner) throw new TypeError("projection cache owner is required");
  if (!key.projection) throw new TypeError("projection name is required");
  if (key.projection_version === "" || key.projection_version === undefined || key.projection_version === null) {
    throw new TypeError("projection_version is required");
  }
}

function keyOf(key: ProjectionCacheKey): string {
  validateKey(key);
  return JSON.stringify([key.owner, key.projection, key.key ?? "", key.projection_version]);
}

function ownerPrefix(owner: string, projection?: string): string {
  return `${owner}\u0000${projection ?? ""}\u0000`;
}

function entryMatches(entry: ProjectionCacheEntry<unknown>, owner: string, projection?: string): boolean {
  return entry.owner === owner && (projection === undefined || entry.projection === projection);
}

/**
 * Version-bound, bounded LRU cache for projections.
 *
 * `getOrCompute` is intentionally not a stale-if-error cache: failed
 * computations are removed and their error is rethrown.
 */
export class ProjectionCache<T> {
  private readonly entries = new Map<string, ProjectionCacheEntry<T>>();
  private readonly generations = new Map<string, number>();
  private readonly inFlight = new Map<string, Promise<ProjectionValue<T>>>();
  private readonly maxEntries: number;
  private cacheHits = 0;
  private cacheMisses = 0;
  private cacheEvictions = 0;

  public constructor(options: ProjectionCacheOptions = {}) {
    const maxEntries = options.maxEntries ?? 256;
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new RangeError("maxEntries must be a positive integer");
    }
    this.maxEntries = maxEntries;
  }

  public get(key: ProjectionCacheKey): ProjectionValue<T> | undefined {
    const encoded = keyOf(key);
    const entry = this.entries.get(encoded);
    if (!entry) {
      this.cacheMisses += 1;
      return undefined;
    }
    this.cacheHits += 1;
    this.entries.delete(encoded);
    this.entries.set(encoded, entry);
    return { value: entry.value, projection_version: entry.projection_version };
  }

  public set(key: ProjectionCacheKey, value: T): ProjectionValue<T> {
    const encoded = keyOf(key);
    let replacedVersion = false;
    for (const [existingKey, entry] of this.entries) {
      if (entry.owner === key.owner && entry.projection === key.projection && entry.projection_version !== key.projection_version) {
        this.entries.delete(existingKey);
        replacedVersion = true;
      }
    }
    if (replacedVersion) this.bumpGeneration(ownerPrefix(key.owner, key.projection));
    const entry: ProjectionCacheEntry<T> = {
      owner: key.owner,
      projection: key.projection,
      ...(key.key === undefined ? {} : { key: key.key }),
      value,
      projection_version: key.projection_version,
    };
    this.entries.delete(encoded);
    this.entries.set(encoded, entry);
    this.evict();
    return { value, projection_version: key.projection_version };
  }

  /** Alias for set, useful at a write/read boundary. */
  public write(key: ProjectionCacheKey, value: T): ProjectionValue<T> {
    this.invalidate(key.owner, key.projection);
    return this.set(key, value);
  }

  /** Invalidate all versions for an owner, optionally one projection. */
  public invalidate(owner: string, projection?: string): void {
    const prefix = ownerPrefix(owner, projection);
    for (const [encoded, entry] of this.entries) {
      if (entryMatches(entry, owner, projection)) this.entries.delete(encoded);
    }
    this.bumpGeneration(prefix);
  }

  public invalidateKey(key: ProjectionCacheKey): void {
    const encoded = keyOf(key);
    this.entries.delete(encoded);
    this.bumpGeneration(ownerPrefix(key.owner, key.projection));
  }

  public clear(): void {
    this.entries.clear();
    this.generations.clear();
  }

  public has(key: ProjectionCacheKey): boolean {
    return this.get(key) !== undefined;
  }

  public size(): number {
    return this.entries.size;
  }

  public stats(): ProjectionCacheStats {
    return {
      size: this.entries.size,
      maxEntries: this.maxEntries,
      hits: this.cacheHits,
      misses: this.cacheMisses,
      evictions: this.cacheEvictions,
    };
  }

  public async getOrCompute(
    key: ProjectionCacheKey,
    compute: () => T | Promise<T>,
  ): Promise<ProjectionValue<T>> {
    const cached = this.get(key);
    if (cached) return cached;
    const encoded = keyOf(key);
    const existing = this.inFlight.get(encoded);
    if (existing) return existing;

    const generationKey = ownerPrefix(key.owner, key.projection);
    const generation = this.generationOf(generationKey);
    const pending = Promise.resolve().then(compute).then((result) => {
      // A write/invalidate may have happened while compute was pending. Do not
      // let the obsolete result repopulate the cache or become observable.
      if (generation !== this.generationOf(generationKey)) {
        throw new ProjectionComputationStaleError();
      }
      return this.set(key, result);
    });
    this.inFlight.set(encoded, pending);
    try {
      return await pending;
    } finally {
      if (this.inFlight.get(encoded) === pending) this.inFlight.delete(encoded);
    }
  }

  private generationOf(key: string): number {
    return this.generations.get(key) ?? 0;
  }

  private bumpGeneration(key: string): void {
    this.generations.set(key, this.generationOf(key) + 1);
  }

  private evict(): void {
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) return;
      this.entries.delete(oldest);
      this.cacheEvictions += 1;
    }
  }
}

export interface StaticTtlCacheOptions {
  readonly ttlMs?: number;
  readonly maxEntries?: number;
  readonly now?: () => number;
}

interface TtlEntry<T> {
  readonly value: T;
  readonly expiresAt: number;
}

/** A bounded LRU cache for data without projection-version semantics. */
export class StaticTtlCache<T> {
  private readonly entries = new Map<string, TtlEntry<T>>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  public constructor(options: StaticTtlCacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_PROJECTION_TTL_MS;
    this.maxEntries = options.maxEntries ?? 256;
    this.now = options.now ?? Date.now;
    if (!Number.isFinite(this.ttlMs) || this.ttlMs < 0) throw new RangeError("ttlMs must be non-negative");
    if (!Number.isInteger(this.maxEntries) || this.maxEntries < 1) throw new RangeError("maxEntries must be a positive integer");
  }

  public get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  public set(key: string, value: T): T {
    this.entries.delete(key);
    this.entries.set(key, { value, expiresAt: this.now() + this.ttlMs });
    this.evict();
    return value;
  }

  public async getOrCompute(key: string, compute: () => T | Promise<T>): Promise<T> {
    const cached = this.get(key);
    if (cached !== undefined) return cached;
    try {
      return this.set(key, await compute());
    } catch (error) {
      this.entries.delete(key);
      throw error;
    }
  }

  public invalidate(key: string): void {
    this.entries.delete(key);
  }

  public clear(): void {
    this.entries.clear();
  }

  public size(): number {
    return this.entries.size;
  }

  private evict(): void {
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) return;
      this.entries.delete(oldest);
    }
  }
}

export function createProjectionCache<T>(options?: ProjectionCacheOptions): ProjectionCache<T> {
  return new ProjectionCache<T>(options);
}

export const StaticProjectionCache = StaticTtlCache;

export function createStaticTtlCache<T>(options?: StaticTtlCacheOptions): StaticTtlCache<T> {
  return new StaticTtlCache<T>(options);
}
