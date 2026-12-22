import { chmodSync, openSync, statSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DiagnosticsDto } from '../../src/shared/schemas';
import { connector, createHarness, createKey, type Harness, seed } from '../helpers/harness';

const run = async (h: Harness, body = {}) => {
  const result = await h.ok<DiagnosticsDto>('POST', '/diagnostics/run', body);
  return {
    ...result,
    by: Object.fromEntries(result.checks.map((check) => [check.id, check])) as Record<
      string,
      DiagnosticsDto['checks'][number]
    >,
  };
};

describe('A31: self-check', () => {
  it('is green on a healthy instance, and changes no record', async () => {
    const h = await createHarness();
    await seed(h);
    await connector(h);
    await createKey(h);
    await h.tick();
    const before = h.rt.db.db.prepare('SELECT COUNT(*) AS n FROM audit_events').get();
    const { checks } = await run(h);
    expect(checks.map((check) => [check.id, check.status])).toEqual(
      checks.map((check) => [check.id, 'ok']),
    );
    expect(checks).toHaveLength(8);
    expect(h.rt.db.db.prepare('SELECT COUNT(*) AS n FROM audit_events').get()).toEqual(before);
    expect(h.slack.messages).toEqual([]);
    expect(await h.ok('GET', '/health')).toMatchObject({ status: 'ok' });
    await run(h, { send_test: true });
    expect(h.slack.messages).toHaveLength(1);
  });

  it('sees a revoked Slack token', async () => {
    const h = await createHarness();
    await seed(h);
    await connector(h);
    await h.tick();
    h.slack.reply = () => ({ json: { ok: false, error: 'token_revoked' } });
    const { by } = await run(h);
    expect(by.slack).toMatchObject({ status: 'failed' });
    expect(by.slack?.action).toBeTruthy();
    expect(await h.ok('GET', '/health')).toMatchObject({ status: 'degraded' });
  });

  it('sees a scheduler that stopped', async () => {
    const h = await createHarness();
    await h.tick();
    h.clock.advance(2 * 86_400_000);
    expect((await run(h)).by.scheduler).toMatchObject({ status: 'failed' });
    await h.tick();
    expect((await run(h)).by.scheduler).toMatchObject({ status: 'ok' });
  });

  it('sees a damaged database', async () => {
    const h = await createHarness();
    await seed(h);
    for (let i = 0; i < 30; i += 1)
      await createKey(h, { name: `Clé ${i}`, usage_note: 'texte '.repeat(100) });
    await h.tick();
    const { db } = h.rt.db;
    const root = (
      db.prepare("SELECT rootpage FROM sqlite_master WHERE name = 'credentials'").get() as {
        rootpage: number;
      }
    ).rootpage;
    const size = db.pragma('page_size', { simple: true }) as number;
    db.pragma('wal_checkpoint(TRUNCATE)');
    const file = openSync(join(h.dataDir, 'blason.sqlite'), 'r+');
    writeSync(file, Buffer.alloc(size, 0x5a), 0, size, (root - 1) * size);
    db.pragma('shrink_memory');
    const { by } = await run(h);
    expect(by.database).toMatchObject({ status: 'failed' });
  });

  it('sees readable sensitive files', async () => {
    const h = await createHarness();
    await h.tick();
    const path = join(h.dataDir, 'blason.sqlite');
    expect(statSync(path).mode & 0o777).toBe(0o600);
    chmodSync(path, 0o644);
    expect((await run(h)).by.rights).toMatchObject({ status: 'failed' });
  });
});
