import { realpath, stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { ControlPlaneApiError } from '../errors.js';
import { isSensitivePath } from '../runtime/sensitive-path.js';

const videoExtensions = new Set(['.mp4', '.mov', '.mkv', '.webm', '.m4v']);

export function assertDecisionPath(path: string, videoOnly = false) {
  const parts = path.replaceAll('\\', '/').split('/');
  if (
    isSensitivePath(path).blocked || parts.some((p) => p === '..' || /^\.env/i.test(p) || /\.(key|pem)$/i.test(p)) ||
    path.includes('\0')
  ) {
    throw new ControlPlaneApiError(403, 'sensitive_path_blocked', 'This input path is blocked.');
  }
  if (videoOnly && !videoExtensions.has(extname(path).toLowerCase())) {
    throw new ControlPlaneApiError(400, 'invalid_video_path', 'Unsupported video extension.');
  }
}
export async function resolveDecisionFile(path: string, videoOnly = false) {
  assertDecisionPath(path, videoOnly);
  const real = await realpath(path).catch(() => {
    throw new ControlPlaneApiError(404, 'input_not_found', 'Input file not found.');
  });
  assertDecisionPath(real, videoOnly);
  if (!(await stat(real)).isFile()) {
    throw new ControlPlaneApiError(400, 'invalid_file', 'Expected a regular input file.');
  }
  return real;
}
