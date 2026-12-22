import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { addDays } from '../../src/server/domain/civil-date';
import { connector, createHarness, seed, TODAY } from '../helpers/harness';

it('5,000 records: filtered list under 200 ms, daily run under 5 s', async () => {
  const h = await createHarness();
  const ids = await seed(h);
  await connector(h);
  const { db } = h.rt.db;
  const now = h.clock.nowUtc();
  db.transaction(() => {
    for (let i = 0; i < 5000; i += 1) {
      const id = randomUUID();
      db.prepare(
        `INSERT INTO credentials (id, name, project_id, app_id, team_id, owner_id, kind, environment, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'api_key', 'production', ?, ?)`,
      ).run(id, `clé ${i}`, ids.project, ids.app, ids.team, ids.owner, now, now);
      db.prepare(
        `INSERT INTO credential_versions (id, credential_id, version_no, issued_on, expires_on, due_set_on, alert_episode, state, created_at, updated_at)
         VALUES (?, ?, 1, '2026-01-01', ?, '2026-01-01', ?, 'current', ?, ?)`,
      ).run(randomUUID(), id, addDays(TODAY, (i % 400) - 20), randomUUID(), now, now);
      db.prepare("INSERT INTO credential_permissions VALUES (?, 'read', 'read')").run(id);
    }
  })();

  const timed = async (run: () => Promise<unknown>) => {
    const start = performance.now();
    await run();
    return performance.now() - start;
  };
  expect(await timed(() => h.tick())).toBeLessThan(5000);
  expect((await h.ok<{ total: number }>('GET', '/alerts?state=open')).total).toBeGreaterThan(500);
  const list = () =>
    h.ok('GET', '/credentials?team=plateforme&status=expiring&search=cl%C3%A9&page_size=50');
  await list();
  const times = [];
  for (let i = 0; i < 5; i += 1) times.push(await timed(list));
  expect(times.sort((a, b) => a - b)[2]).toBeLessThan(200);
  expect(await timed(() => h.ok('GET', '/summary'))).toBeLessThan(500);
}, 60_000);
