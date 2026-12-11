export type HookName = 'chat.message.willSend' | 'chat.message.didSend' | 'chat.message.didReceive' | 'tool.willExecute' | 'tool.didExecute' | 'tool.onError';
export type HookHandler<T = Record<string, unknown>> = (payload: T) => T | void | Promise<T | void>;
export interface HookRegistration { name: HookName; priority?: number; handler: HookHandler; pluginId?: string }

export class HookBus {
  private hooks = new Map<HookName, HookRegistration[]>();
  register(registration: HookRegistration): () => void {
    const list = this.hooks.get(registration.name) ?? [];
    list.push(registration);
    list.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
    this.hooks.set(registration.name, list);
    return () => { const current = this.hooks.get(registration.name) ?? []; this.hooks.set(registration.name, current.filter((h) => h !== registration)); };
  }
  async run<T extends Record<string, unknown>>(name: HookName, payload: T, options?: { recomputeRisk?: (p: T) => T | Promise<T> }): Promise<T> {
    let value = { ...payload } as T;
    for (const hook of [...(this.hooks.get(name) ?? [])]) {
      const result = await hook.handler(value);
      if (result && typeof result === 'object') value = { ...value, ...result };
    }
    if (name === 'tool.willExecute' && options?.recomputeRisk) {
      const before = typeof (value as T & { risk_tier?: number }).risk_tier === 'number' ? (value as T & { risk_tier?: number }).risk_tier! : 0;
      const recomputed = await options.recomputeRisk(value);
      const next = recomputed as T & { risk_tier?: number };
      if (typeof next.risk_tier === 'number' && next.risk_tier < before) next.risk_tier = before;
      value = next;
    }
    return value;
  }
  registrations(name?: HookName) { return name ? [...(this.hooks.get(name) ?? [])] : [...this.hooks.values()].flat(); }
  emit<T extends Record<string, unknown>>(name: HookName, payload: T, options?: { recomputeRisk?: (p: T) => T | Promise<T> }) { return this.run(name, payload, options); }
}

export const lifecycleHooks = new HookBus();
export default HookBus;
