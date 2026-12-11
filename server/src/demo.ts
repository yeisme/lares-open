import { createSeededControlPlane, FakeHermesAdapter, type ControlPlane } from './core.js';
import { applyWorkspacePreset } from './presets.js';
import { socialHub } from './social/routes.js';

export const DEMO_OWNER = 'yeisme';

/**
 * Sample workspace for `bun run demo`: the existing seeded goals, bots, todos and runs, plus one social
 * space (company archetype) with its default roster and groups. Pure local state; contacts nothing.
 */
export function buildDemoControlPlane(owner = DEMO_OWNER): ControlPlane {
  // Paid model calls are opt-in; the demo never opts in, whatever the shell has exported.
  delete process.env.PA_SOCIAL_LIVE_LLM;
  delete process.env.PA_NATIVE_LIVE_LLM;
  const control = createSeededControlPlane(new FakeHermesAdapter(), owner);
  applyWorkspacePreset(control, owner, 'herdr_workspace');
  control.fakeReplyDelayMs = null;
  socialHub(control).svc.createSpace(owner, { archetype: 'company', name: 'Demo Studio' });
  return control;
}
