import { byokStore, isByokProviderId, resolveActiveLlmConfig } from '../steward/byok-store.js';
import { chatComplete } from '../steward/llm.js';
import type { RuntimeDriver, RuntimeRegistry } from '../runtime/registry.js';
import type { Store } from '../goals/store.js';
import type { DelegatedRun } from './delegation.js';

const installed = new WeakSet<RuntimeDriver>();

/** Keep admission attributed to the team member. The runtime receives a new
 * provider session key for each child, including after a queued claim. Native
 * chat also needs a packet-only model request since it loads owner context.
 */
export function bindDelegationRuntime(host: { readonly runtimes: RuntimeRegistry; readonly store: Store }, runtimeRef: string) {
  const driver = host.runtimes.get(runtimeRef);
  if (!driver?.sendTurn || installed.has(driver)) return;
  const ordinaryTurn = driver.sendTurn.bind(driver);
  driver.sendTurn = async (lane, text, meta) => {
    const run: DelegatedRun | undefined = meta?.runRef ? host.store.runs.get(meta.runRef) : undefined;
    if (!run?.parent_run_ref) return ordinaryTurn(lane, text, meta);
    const packet = run.delegation_packet;
    if (!packet || run.owner_ref !== meta?.owner || host.store.killSwitches.runtime || host.store.deviceLocked.get(run.owner_ref)) {
      return { status: 'rejected', message: 'Delegated model context unavailable.' };
    }
    if (runtimeRef !== 'rt_pa_native') {
      return ordinaryTurn('run:' + run.ref, JSON.stringify(packet), { owner: run.owner_ref, runRef: run.ref });
    }
    const bot = run.delegated_member_ref ? host.store.bots.get(run.delegated_member_ref) : undefined;
    const provider = bot?.model_override?.provider_id;
    const tier = bot?.model_tier ?? 'balanced_work';
    const cfg = provider
      ? isByokProviderId(provider) && byokStore.getRaw(run.owner_ref, provider)?.enabled && byokStore.resolveProviderForTest(run.owner_ref, provider, tier)
      : await resolveActiveLlmConfig(run.owner_ref, tier);
    if (!cfg) return { status: 'rejected', message: 'No configured provider for this delegated model turn.' };
    const result = await chatComplete({ ...cfg, model: bot?.model_override?.model ?? cfg.model },
      [{ role: 'user', content: JSON.stringify(packet) }], { max_tokens: 1024 });
    if (result.kind === 'ok') return { status: 'done', reply: result.text };
    return { status: result.kind === 'unknown' ? 'unknown' : 'rejected', message: result.message };
  };
  installed.add(driver);
}
