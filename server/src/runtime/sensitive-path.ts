import { basename, normalize } from 'node:path';

/**
 * Hard-block sensitive files: `.ssh/`, `.env*`, `*.pem`, `*.key`.
 * Checked on both the raw input path and the resolved realpath.
 */
export function isSensitivePath(filePath: string): { blocked: boolean; reason?: string } {
  const normalized = normalize(filePath).replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  for (const seg of segments) {
    const lower = seg.toLowerCase();
    if (lower === '.ssh') {
      return { blocked: true, reason: 'Access to .ssh/ directory is hard-blocked.' };
    }
    if (lower === '.env' || lower.startsWith('.env.')) {
      return { blocked: true, reason: 'Access to .env* files is hard-blocked.' };
    }
  }
  const base = basename(normalized).toLowerCase();
  if (base === '.env' || base.startsWith('.env.')) {
    return { blocked: true, reason: 'Access to .env* files is hard-blocked.' };
  }
  if (base.endsWith('.pem') || base.endsWith('.key')) {
    return { blocked: true, reason: 'Access to private key (*.pem / *.key) files is hard-blocked.' };
  }
  return { blocked: false };
}
