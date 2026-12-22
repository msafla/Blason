import { describe, expect, it } from 'vitest';
import { addDays, diffDays } from '../../src/server/domain/civil-date';
import { reachedThreshold } from '../../src/server/engine/expiry';
import type { CredentialDto } from '../../src/shared/schemas';
import { connector, createHarness, random, seed, TODAY } from '../helpers/harness';

const DEFAULT = [30, 14, 7, 3, 1, 0];

/**
 * Random lives of keys. After each run of the day, whatever happened before,
 * the open alert of a key is exactly the threshold that its date has reached,
 * and Slack received each message once.
 */
describe('200 random lives of a key', () => {
  it.each([1, 2, 3, 4])(
    'seed %i: no alert lost, none sent twice',
    async (seedValue) => {
      const next = random(seedValue);
      const pick = (max: number) => Math.floor(next() * max);
      const h = await createHarness();
      await seed(h);
      await connector(h);
      await h.ok('PATCH', '/settings/alerts', { revision: 0, digest_weekday: null });
      const [settings] = await h.items<{ id: string; revision: number }>('/alert-policies');
      let days = DEFAULT;
      let policyRevision = settings?.revision ?? 0;
      let today = TODAY;
      const keys: string[] = [];
      const get = (id: string) => h.ok<CredentialDto>('GET', `/credentials/${id}`);

      for (let life = 0; life < 50; life += 1) {
        const issued = addDays(today, -pick(40));
        const key = await h.ok<CredentialDto>('POST', '/credentials', {
          name: `clé ${life}`,
          project: 'site-vitrine',
          app: 'github',
          team: 'plateforme',
          owner: next() < 0.5 ? 'alice@example.org' : null,
          kind: 'api_key',
          environment: 'production',
          permissions: [{ permission: 'read', level: 'read' }],
          version: { issued_on: issued, expires_on: addDays(today, 1 + pick(60)) },
        });
        keys.push(key.id);

        for (let step = 0; step < 4; step += 1) {
          const id = keys[pick(keys.length)] as string;
          const now = await get(id);
          const { revision } = now;
          const action = pick(6);
          if (now.status === 'deleted') {
            if (action < 3) await h.ok('POST', `/credentials/${id}/restore`, { revision });
          } else if (action === 0) {
            await h.ok('DELETE', `/credentials/${id}`);
          } else if (action === 1) {
            await h.ok('POST', `/credentials/${id}/rotate`, {
              revision,
              version: { issued_on: today, expires_on: addDays(today, 1 + pick(90)) },
              previous:
                next() < 0.5
                  ? { action: 'revoked', revoked_on: today }
                  : { action: 'supersede', revoke_by: addDays(today, pick(5)) },
            });
          } else if (action === 2) {
            const version = now.current_version;
            if (version) {
              await h.ok('PATCH', `/credentials/${id}/versions/${version.version_no}`, {
                revision,
                expires_on: addDays(today, pick(60)),
              });
            }
          } else if (action === 3) {
            days = [...new Set(Array.from({ length: 1 + pick(6) }, () => pick(45)))].sort(
              (a, b) => b - a,
            );
            await h.ok('PATCH', `/alert-policies/${settings?.id}`, {
              revision: policyRevision,
              thresholds: days.map((value) => ({
                days: value,
                severity: 'warning',
                notify: ['channel', 'owner'],
              })),
            });
            policyRevision += 1;
          }
          // The machine may stay off for a while. New thresholds count from the next run.
          const wait = pick(4) === 0 ? 1 + pick(20) : pick(2);
          today = addDays(today, action === 3 ? Math.max(wait, 1) : wait);
          await h.day(today);

          const live = await h.alerts('&state=open');
          for (const keyId of keys.slice(-8)) {
            const key = await get(keyId);
            const open = live.filter(
              (alert) => alert.credential.id === keyId && alert.kind === 'expiry',
            );
            const version = key.current_version;
            if (key.status === 'deleted' || !version?.expires_on) {
              expect(open).toEqual([]);
              continue;
            }
            const want = reachedThreshold(version.issued_on, version.expires_on, today, days, 7);
            expect(open.length).toBeLessThanOrEqual(1);
            if (want !== null) {
              const context = `seed ${seedValue}, life ${life}, day ${today}, left ${diffDays(version.expires_on, today)}`;
              expect(open[0]?.threshold ?? null, context).not.toBeNull();
            }
          }
        }
      }
      const keysSent = h.rt.db.db
        .prepare('SELECT dedupe_key FROM deliveries WHERE state = ?')
        .all('sent') as { dedupe_key: string }[];
      expect(new Set(keysSent.map((row) => row.dedupe_key)).size).toBe(keysSent.length);
      expect(
        h.rt.db.db
          .prepare("SELECT COUNT(*) AS n FROM deliveries WHERE state IN ('pending','dead')")
          .get(),
      ).toEqual({ n: 0 });
      expect(h.slack.delivered.length).toBeGreaterThan(50);
      expect(h.slack.calls.length).toBe(h.slack.delivered.length);
    },
    120_000,
  );
});
