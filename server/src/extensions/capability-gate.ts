import { ControlPlaneApiError } from '../errors.js';

export interface ExtensionCapabilityFlags {
  dev_host_git: boolean;
  dev_host_worktree: boolean;
  vertical_commerce: boolean;
  vertical_media: boolean;
  vertical_scenarios: boolean;
  visual_office_3d: boolean;
  visual_gallery_spatial: boolean;
}

export type ExtensionKey = keyof ExtensionCapabilityFlags;

function enabled(value: string | undefined): boolean {
  return value === '1' || value === 'true';
}

export function resolveExtensionFlagsFromEnv(
  env: Record<string, string | undefined> = process.env,
): ExtensionCapabilityFlags {
  const devHost = enabled(env.LARES_ENABLE_DEV_HOST);
  const vertical = env.LARES_ENABLE_VERTICAL_EXTENSIONS ?? env.LARES_ENABLE_VERTICAL_MODULES;
  return {
    dev_host_git: devHost,
    dev_host_worktree: devHost,
    vertical_commerce: enabled(env.LARES_ENABLE_COMMERCE ?? vertical),
    vertical_media: enabled(env.LARES_ENABLE_MEDIA ?? vertical),
    vertical_scenarios: enabled(env.LARES_ENABLE_SCENARIOS ?? vertical),
    visual_office_3d: enabled(env.LARES_ENABLE_VISUAL_OFFICE_3D),
    visual_gallery_spatial: enabled(env.LARES_ENABLE_VISUAL_GALLERY_SPATIAL),
  };
}

function disabledMessage(extension: ExtensionKey): string {
  return `Extension ${extension} is disabled.`;
}

export function extensionDisabledResponse(extension: ExtensionKey): Response {
  return Response.json({ error: { code: 'extension_disabled', extension, message: disabledMessage(extension) } }, { status: 501 });
}

export function assertExtensionEnabled(extension: ExtensionKey): void {
  if (!resolveExtensionFlagsFromEnv()[extension]) {
    throw new ControlPlaneApiError(501, 'extension_disabled', disabledMessage(extension), false, 'enable_extension', undefined, { extension });
  }
}
