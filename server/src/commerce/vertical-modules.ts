import { resolveExtensionFlagsFromEnv } from '../extensions/capability-gate.js';

export function verticalModulesEnabled(): boolean {
  const flags = resolveExtensionFlagsFromEnv();
  return flags.vertical_commerce || flags.vertical_media || flags.vertical_scenarios;
}

export function actionEnabled(action: string): boolean {
  if (action.startsWith('media.') || action.startsWith('video.decision.')) return resolveExtensionFlagsFromEnv().vertical_media;
  if (action.startsWith('commerce.')) return resolveExtensionFlagsFromEnv().vertical_commerce;
  if (action.startsWith('crew.') || action === 'playbook.skillify') return resolveExtensionFlagsFromEnv().vertical_scenarios;
  return true;
}
