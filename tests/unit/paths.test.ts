import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { canonicalDataDir, ensurePrivateDir } from '../../src/server/storage/paths';

const dirs: string[] = [];
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'blason-paths-'));
  dirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe('managed paths', () => {
  it('creates a canonical data directory', () => {
    const base = temp();
    const dir = canonicalDataDir(join(base, 'instance'));
    expect(existsSync(dir)).toBe(true);
    expect(dir.endsWith('instance')).toBe(true);
  });

  it('creates private directories on POSIX', () => {
    const dir = join(temp(), 'private');
    ensurePrivateDir(dir);
    expect(existsSync(dir)).toBe(true);
    if (process.platform !== 'win32') {
      expect(statSync(dir).mode & 0o777).toBe(0o700);
    }
  });
});
