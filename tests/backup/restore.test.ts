import { randomUUID } from 'node:crypto';
import { chmodSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type RestorePhase, recoverOnStartup } from '../../src/server/backups/recovery';
import { restoreBackup } from '../../src/server/backups/restore';
import type { AlertDto, CredentialDto, DiagnosticsDto } from '../../src/shared/schemas';
import {
  connector,
  createHarness,
  createKey,
  errorCode,
  type Harness,
  seed,
} from '../helpers/harness';

type Feed = { items: { id: string; type: string }[]; next_after: number; feed_id: string };

async function ready(): Promise<Harness> {
  const h = await createHarness();
  await seed(h);
  await connector(h);
  return h;
}
const save = async (h: Harness) => (await h.ok<{ id: string }>('POST', '/backups')).id;
const preview = async (h: Harness, id: string) =>
  h.ok<{ id: string; losses: Record<string, number> }>('POST', `/backups/${id}/restore-preview`);
async function restore(h: Harness, id: string) {
  const { id: preview_id } = await preview(h, id);
  return h.ok<{ feed_id: string }>('POST', `/backups/${id}/restore`, { preview_id });
}

describe('backup and restore', () => {
  it('keeps backup files for the owner only, without leftovers', async () => {
    const h = await ready();
    const dir = join(h.rt.dataDir, 'backups');
    const state = () =>
      readdirSync(dir).map((name) => [
        name.replace(/^[^.]+/, ''),
        (statSync(join(dir, name)).mode & 0o777).toString(8),
      ]);
    const id = await save(h);
    expect(state().sort()).toEqual([
      ['.json', '600'],
      ['.sqlite', '600'],
    ]);
    await restore(h, id);
    for (const [suffix, mode] of state()) {
      expect(suffix).toMatch(/^\.(json|sqlite)$/);
      expect(mode).toBe('600');
    }
    chmodSync(join(dir, `${id}.sqlite`), 0o644);
    const { checks } = await h.ok<DiagnosticsDto>('POST', '/diagnostics/run', {});
    const told = checks.filter((check) => check.detail.includes(`${id}.sqlite`));
    expect(told.map((check) => check.status)).toEqual(['failed']);
  });

  it('A18: alerts already sent do not leave again', async () => {
    const h = await ready();
    await createKey(h, {}, { expires_on: '2026-12-25' });
    // The backup is taken while the messages still wait.
    const id = await save(h);
    await h.flush();
    expect(h.slack.delivered).toHaveLength(3);
    await restore(h, id);
    expect((await h.deliveries('&state=pending')).length).toBe(3);
    await h.tick();
    await h.flush();
    await h.day('2026-12-22');
    expect(h.slack.delivered).toHaveLength(3);
    expect((await h.deliveries()).map((row) => row.state)).toEqual(['sent', 'sent', 'sent']);
  });

  it('brings back keys, alerts and settings as they were, and says what is lost', async () => {
    const h = await ready();
    const kept = await createKey(h, {}, { expires_on: '2026-12-25' });
    const snapshot = async () => ({
      keys: await h.items<CredentialDto>('/credentials'),
      alerts: (await h.alerts()).map(({ deliveries: _, ...alert }: AlertDto) => alert),
      policies: await h.items('/alert-policies'),
    });
    const before = await snapshot();
    const id = await save(h);
    await h.ok('DELETE', `/credentials/${kept.id}`);
    await createKey(h, { name: 'Après' });
    const { losses } = await preview(h, id);
    expect(losses).toMatchObject({ credentials: 1, versions: 1 });
    expect(losses.audit_events).toBeGreaterThan(1);
    await restore(h, id);
    expect(await snapshot()).toEqual(before);
    const reasons = (await h.items<{ reason: string }>('/backups')).map((item) => item.reason);
    expect(reasons).toContain('pre_restore');
    // The connection survives: accounts are not part of a backup.
    expect((await h.call('GET', '/summary')).statusCode).toBe(200);
  });

  it('A24: an old cursor receives 410 cursor_reset', async () => {
    const h = await ready();
    const id = await save(h);
    await createKey(h);
    const { next_after, feed_id } = await h.ok<Feed>('GET', '/events?after=0&limit=500');
    expect((await h.call('GET', `/events?after=${next_after}&feed=${feed_id}`)).statusCode).toBe(
      200,
    );
    await restore(h, id);
    const response = await h.call('GET', `/events?after=${next_after}&feed=${feed_id}`);
    expect([response.statusCode, errorCode(response)]).toEqual([410, 'cursor_reset']);
    expect((await h.call('GET', '/events?after=0')).statusCode).toBe(200);
  });

  it('refuses a stale, used, expired or foreign preview, and an altered backup', async () => {
    const h = await ready();
    const id = await save(h);
    const attempt = async (preview_id: string) =>
      errorCode(await h.call('POST', `/backups/${id}/restore`, { preview_id }));
    expect(await attempt(randomUUID())).toBe('preview_not_found');
    const stale = await preview(h, id);
    await h.ok('POST', '/teams', { slug: 'data', name: 'Data' });
    expect(await attempt(stale.id)).toBe('preview_stale');
    const late = await preview(h, id);
    h.clock.advance(3_600_000);
    expect(await attempt(late.id)).toBe('preview_expired');
    const altered = await preview(h, id);
    const file = join(
      h.dataDir,
      'backups',
      readdirSync(join(h.dataDir, 'backups')).find(
        (name) => name.includes(id) && name.endsWith('.sqlite'),
      ) as string,
    );
    const bytes = readFileSync(file);
    bytes[bytes.length - 1] = (bytes.at(-1) as number) ^ 1;
    writeFileSync(file, bytes);
    expect(await attempt(altered.id)).toBe('backup_changed');
    expect(errorCode(await h.call('POST', `/backups/${id}/restore-preview`))).toBe(
      'backup_corrupt',
    );
  });

  it.each<[RestorePhase, 'before' | 'after']>([
    ['prepared', 'after'],
    ['old_moved', 'after'],
    ['new_installed', 'after'],
    ['committed', 'before'],
  ])('survives a power cut in phase %s', async (phase, expected) => {
    const h = await ready();
    const id = await save(h);
    await createKey(h, { name: 'Après' });
    const { id: previewId } = await preview(h, id);
    await expect(
      restoreBackup(h.rt, id, previewId, {
        onPhase: (reached) => {
          if (reached === phase) throw new Error('power cut');
        },
      }),
    ).rejects.toThrow('power cut');
    await h.close();
    recoverOnStartup(h.dataDir);
    const again = await createHarness({ dataDir: h.dataDir });
    const names = (await again.items<{ name: string }>('/credentials')).map((key) => key.name);
    // Either whole state is right; a mix or an empty base never is.
    expect([phase, names]).toEqual([phase, expected === 'after' ? ['Après'] : []]);
  });
});
