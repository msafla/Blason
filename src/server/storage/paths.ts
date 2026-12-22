import { chmodSync, mkdirSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Resolves the data directory to an absolute canonical path and creates it.
 * The caller must verify it is not a symlink/reparse component in managed
 * subfolders before writing sensitive files.
 */
export function canonicalDataDir(raw: string): string {
  const absolute = resolve(raw);
  mkdirSync(absolute, { recursive: true });
  return realpathSync(absolute);
}

export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
  if (process.platform !== 'win32') {
    chmodSync(dir, 0o700);
  }
}
