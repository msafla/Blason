import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { detectKnownSecret, detectSecret, scanForSecrets } from '../../src/shared/secret-guard';
import { random } from '../helpers/harness';
import { FORMATS, text } from '../helpers/keys';

describe('known formats', () => {
  const next = random(7);
  it.each(Object.entries(FORMATS).filter(([name]) => name !== 'unknown'))(
    'refuses %s, alone or inside a sentence',
    (_name, make) => {
      for (let i = 0; i < 1000; i += 1) {
        const key = make(next);
        expect(detectKnownSecret(key), key.slice(0, 6)).not.toBeNull();
        expect(detectKnownSecret(`voici la clé: ${key}, merci`)).not.toBeNull();
      }
    },
  );
});

describe('unknown formats', () => {
  const rate = (make: () => string) =>
    Array.from({ length: 5000 }, make).filter((key) => detectSecret(key) !== null).length / 5000;

  it('reaches the measures of the specification', () => {
    const next = random(11);
    expect(rate(() => text(next, 32))).toBeGreaterThan(0.99);
    expect(rate(() => text(next, 32, '0123456789abcdef'))).toBeGreaterThan(0.99);
    expect(rate(() => randomBytes(32).toString('base64url'))).toBeGreaterThan(0.8);
  });

  it('lets ordinary text, identifiers and dates through', () => {
    for (const value of [
      'Déploiement CI du site vitrine, branche main',
      'https://vault.example.org/ui/ci-github',
      randomUUID(),
      '2026-12-25T10:00:00.000Z',
      'BLASON_SECRET_SLACK_PLATEFORME_PRODUCTION_2',
      'repo:read, packages:write, admin:org',
      'contact: alice.martin@example.org',
      'a'.repeat(200),
      'x9Qf',
    ]) {
      expect(detectSecret(value), value).toBeNull();
    }
  });
});

describe('scanForSecrets', () => {
  it('names the field and never the value, even for a pasted property name', () => {
    const next = random(3);
    const key = FORMATS.github?.(next) as string;
    const found = scanForSecrets({
      version: { vault_url: `https://v.example/${text(next, 40)}` },
      list: [key],
    });
    expect(found).toEqual([expect.objectContaining({ field: 'list.0', level: 'known' })]);
    const asName = scanForSecrets({ a: { [key]: 1 } });
    expect(asName[0]?.field).toBe('a');
    expect(JSON.stringify([found, asName])).not.toContain(key);
  });

  it('still refuses a known key inside a vault link', () => {
    const key = FORMATS.stripe?.(random(5)) as string;
    expect(scanForSecrets({ vault_url: `https://v.example/${key}` })).toHaveLength(1);
  });
});
