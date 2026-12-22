import { describe, expect, it } from 'vitest';
import { addDays } from '../../src/server/domain/civil-date';
import type { AlertDto, CredentialDto } from '../../src/shared/schemas';
import {
  connector,
  createHarness,
  createKey,
  errorCode,
  type Harness,
  seed,
  TODAY,
} from '../helpers/harness';

async function ready(now?: string): Promise<Harness> {
  const h = await createHarness(now ? { now } : {});
  await seed(h);
  await connector(h);
  // The weekly digest has its own test.
  await h.ok('PATCH', '/settings/alerts', { revision: 0, digest_weekday: null });
  return h;
}
const thresholds = (alerts: AlertDto[]) =>
  alerts.map((alert) => alert.threshold).sort((a, b) => b - a);
/** One message per recipient: count the channel only. */
const toChannel = (h: Harness) =>
  h.slack.delivered.filter((call) => call.body.channel === 'C0PLATEFORME');
type Policy = { id: string; revision: number };
const policy = async (h: Harness) => (await h.items<Policy>('/alert-policies'))[0] as Policy;

describe('A2: a machine that is always on', () => {
  it('raises each threshold exactly once, then repeats every seven days', async () => {
    const h = await ready();
    await createKey(h, {}, { expires_on: '2027-01-25' });
    for (let day = 0; day <= 50; day += 1) {
      await h.day(addDays(TODAY, day));
      await h.tick();
      await h.tick();
    }
    expect(thresholds(await h.alerts())).toEqual([30, 14, 7, 3, 1, 0, -1, -8, -15]);
    expect(toChannel(h)).toHaveLength(9);
    expect(new Set(toChannel(h).map((call) => call.body.text)).size).toBe(9);
  });

  it('tells the people that each threshold names', async () => {
    const h = await ready();
    await createKey(h, {}, { expires_on: '2027-01-25' });
    const recipients = async (day: string) => {
      h.slack.clear();
      await h.day(day);
      return h.slack.delivered.map((call) => call.body.channel).sort();
    };
    expect(await recipients('2026-12-26')).toEqual(['C0PLATEFORME']);
    expect(await recipients('2027-01-11')).toEqual(['C0PLATEFORME', 'U0ALICE01']);
    expect(await recipients('2027-01-24')).toEqual(['C0PLATEFORME', 'U0ALICE01', 'U0BRUNO01']);
  });
});

describe('A3: a machine off for 1 to 60 days', () => {
  it('sends one alert per key at the right threshold when it comes back', async () => {
    const h = await ready();
    const key = await createKey(h, {}, { expires_on: '2027-01-25' });
    for (let off = 1; off <= 60; off += 1) {
      // Each case starts again from the same evening.
      h.rt.db.db.exec(
        'DELETE FROM deliveries; DELETE FROM alerts; UPDATE scheduler_state SET last_tick_on = NULL',
      );
      h.rt.db.db.exec(`UPDATE credential_versions SET alert_episode = 'run-${off}'`);
      h.slack.clear();
      await h.day(TODAY);
      expect(await h.alerts()).toEqual([]);
      const back = addDays(TODAY, off);
      await h.day(back);
      const left = 34 - off;
      const want =
        left > 30
          ? null
          : left < 0
            ? -1 - 7 * Math.floor((-left - 1) / 7)
            : [0, 1, 3, 7, 14, 30].find((day) => left <= day);
      expect([off, thresholds(await h.alerts())]).toEqual([off, want === null ? [] : [want]]);
      expect(toChannel(h)).toHaveLength(want === null ? 0 : 1);
    }
    expect(key.status).toBe('valid');
  });
});

describe('A4: short keys', () => {
  it('a 5-day key skips D-30, D-14 and D-7', async () => {
    const h = await ready();
    await createKey(h, {}, { issued_on: TODAY, expires_on: addDays(TODAY, 5) });
    for (let day = 0; day <= 5; day += 1) await h.day(addDays(TODAY, day));
    expect(thresholds(await h.alerts())).toEqual([3, 1, 0]);
  });
});

describe('A5, A22: changing the date', () => {
  it('closes the old alerts, computes again, and speaks once more when the first date returns', async () => {
    const h = await ready();
    const key = await createKey(h, {}, { expires_on: '2026-12-29' });
    await h.flush();
    const change = (expires_on: string, revision: number) =>
      h.ok('PATCH', `/credentials/${key.id}/versions/1`, { revision, expires_on });
    await change('2027-06-30', 0);
    expect((await h.alerts('&state=open')).length).toBe(0);
    await change('2026-12-29', 1);
    await h.flush();
    for (let turn = 0; turn < 3; turn += 1) await h.tick();
    await h.flush();
    expect((await h.alerts('&state=open')).map((alert) => alert.threshold)).toEqual([7]);
    expect((await h.alerts('&state=resolved')).map((alert) => alert.threshold)).toEqual([7]);
    expect(toChannel(h)).toHaveLength(2);
  });
});

describe('A19, A21: delete and restore', () => {
  it('goes silent, then recovers its history and speaks once', async () => {
    const h = await ready();
    const key = await createKey(h, {}, { expires_on: '2026-12-29' });
    await h.flush();
    await h.ok('DELETE', `/credentials/${key.id}`);
    expect(await h.alerts('&state=open')).toEqual([]);
    await h.ok('POST', `/credentials/${key.id}/restore`, { revision: 1 });
    await h.flush();
    expect(toChannel(h)).toHaveLength(2);

    await h.ok('DELETE', `/credentials/${key.id}`);
    h.slack.clear();
    for (let day = 1; day <= 12; day += 1) await h.day(addDays(TODAY, day));
    expect(h.slack.delivered).toEqual([]);
    const back = await h.ok<CredentialDto>('POST', `/credentials/${key.id}/restore`, {
      revision: 3,
    });
    expect(back.status).toBe('expired');
    await h.flush();
    expect(toChannel(h)).toHaveLength(1);
    const actions = (await h.items<{ action: string }>(`/credentials/${key.id}/audit-events`)).map(
      (item) => item.action,
    );
    expect(actions.filter((action) => action === 'restored')).toHaveLength(2);
    expect(actions).toContain('created');
  });
});

describe('rotation and revocation reminders', () => {
  it('stops the old date, then asks to revoke the old key', async () => {
    const h = await ready();
    const key = await createKey(h, {}, { expires_on: '2026-12-29' });
    await h.flush();
    h.slack.clear();
    await h.ok('POST', `/credentials/${key.id}/rotate`, {
      revision: 0,
      version: { issued_on: TODAY, expires_on: '2027-12-22' },
      previous: { action: 'supersede', revoke_by: '2026-12-24' },
    });
    for (let day = 0; day <= 3; day += 1) await h.day(addDays(TODAY, day));
    const alerts = await h.alerts();
    expect(alerts.filter((alert) => alert.kind === 'expiry' && alert.state !== 'resolved')).toEqual(
      [],
    );
    expect(
      alerts
        .filter((alert) => alert.kind === 'revoke')
        .map((alert) => alert.threshold)
        .sort((a, b) => b - a),
    ).toEqual([1, 0, -1]);
    expect(toChannel(h)[0]?.body.text).toContain('révoquer');
  });

  it('announces a review date for a key that never expires', async () => {
    const h = await ready();
    await createKey(
      h,
      {},
      { expires_on: null, review_on: '2027-01-06', no_expiry_reason: 'Imposé' },
    );
    await h.day('2026-12-23');
    expect((await h.alerts()).map((alert) => [alert.kind, alert.threshold])).toEqual([
      ['review', 14],
    ]);
  });
});

describe('taking charge', () => {
  it('silences the weekly repeat for 14 days, not longer', async () => {
    const h = await ready();
    await createKey(h, {}, { expires_on: '2026-12-21' });
    await h.day(TODAY);
    const [alert] = await h.alerts();
    await h.ok('POST', `/alerts/${alert?.id}/acknowledge`);
    h.slack.clear();
    for (let day = 1; day < 14; day += 1) await h.day(addDays(TODAY, day));
    expect(h.slack.delivered).toEqual([]);
    await h.day(addDays(TODAY, 14));
    expect(toChannel(h)).toHaveLength(1);
  });
});

describe('A29: thresholds', () => {
  it('changed through the API, they apply to the next run', async () => {
    const h = await ready();
    await createKey(h, {}, { expires_on: '2027-02-10' });
    await h.day(TODAY);
    expect(await h.alerts()).toEqual([]);
    const { id, revision } = await policy(h);
    const thresholds60 = [
      { days: 60, severity: 'info', notify: ['channel'] },
      { days: 0, severity: 'critical', notify: ['channel', 'owner'] },
    ];
    expect(
      await h.ok('POST', `/alert-policies/${id}/preview`, { thresholds: thresholds60 }),
    ).toMatchObject({ alerts: 1 });
    expect(await h.alerts()).toEqual([]);
    await h.ok('PATCH', `/alert-policies/${id}`, { revision, thresholds: thresholds60 });
    await h.day('2026-12-23');
    expect((await h.alerts()).map((alert) => [alert.threshold, alert.severity])).toEqual([
      [60, 'info'],
    ]);
  });

  it('refuses an invalid policy without any effect', async () => {
    const h = await ready();
    const before = await policy(h);
    for (const body of [
      { thresholds: [] },
      { thresholds: [{ days: 7, severity: 'critical', notify: [] }] },
      { thresholds: [{ days: -1, severity: 'critical', notify: ['channel'] }] },
      { thresholds: [{ days: 366, severity: 'critical', notify: ['channel'] }] },
      { thresholds: [7, 7].map((days) => ({ days, severity: 'critical', notify: ['channel'] })) },
      {
        thresholds: Array.from({ length: 13 }, (_, days) => ({
          days,
          severity: 'info',
          notify: ['channel'],
        })),
      },
      { repeat_expired_days: 0 },
      { repeat_expired_days: 31 },
    ]) {
      const response = await h.call('PATCH', `/alert-policies/${before.id}`, {
        revision: before.revision,
        ...body,
      });
      expect([JSON.stringify(body), response.statusCode]).toEqual([JSON.stringify(body), 422]);
    }
    expect(await policy(h)).toEqual(before);
    expect(
      errorCode(
        await h.call('PATCH', '/settings/alerts', { revision: 1, timezone: 'Mars/Phobos' }),
      ),
    ).toBe('validation_error');
  });
});

describe('daily run', () => {
  it('waits for the set time, in the set time zone, in summer and in winter', async () => {
    const h = await ready('2027-07-01T06:59:00.000Z');
    await h.tick();
    await createKey(h, {}, { expires_on: '2027-07-31' });
    h.rt.db.db.exec('DELETE FROM deliveries; DELETE FROM alerts');
    await h.tick();
    expect(await h.alerts()).toEqual([]);
    h.clock.set('2027-07-01T07:00:00.000Z');
    await h.tick();
    expect(thresholds(await h.alerts())).toEqual([30]);
    expect(await h.ok('GET', '/health')).toMatchObject({ last_tick_on: '2027-07-01' });
    h.clock.set('2027-12-01T07:30:00.000Z');
    await h.tick();
    expect(await h.ok('GET', '/health')).toMatchObject({ last_tick_on: '2027-11-30' });
  });

  it('sends the weekly digest once per channel, on its day', async () => {
    const h = await ready();
    await h.ok('PATCH', '/settings/alerts', { revision: 1, digest_weekday: 1 });
    await createKey(h, {}, { expires_on: '2027-01-15' });
    await h.day(TODAY);
    h.slack.clear();
    await h.day('2026-12-28');
    const digests = h.slack.delivered.filter((call) =>
      call.body.text?.startsWith('Résumé de la semaine'),
    );
    expect(digests.map((call) => call.body.channel)).toEqual(['C0PLATEFORME']);
    expect(digests[0]?.body.text).toContain(
      'Déploiement CI, GitHub, production : échéance dans 18 jours',
    );
    const rows = (await h.deliveries()).filter((row) => row.kind === 'digest');
    expect(rows).toHaveLength(1);
    await h.tick();
    expect((await h.deliveries()).filter((row) => row.kind === 'digest')).toHaveLength(1);
  });
});

describe('events', () => {
  it('gives the feed in order, readable by an automation', async () => {
    const h = await ready();
    const start = await h.ok<{ next_after: number }>('GET', '/events?after=0&limit=500');
    await createKey(h, {}, { expires_on: '2026-12-25' });
    const page = await h.ok<{ items: { type: string; data: Record<string, unknown> }[] }>(
      'GET',
      `/events?after=${start.next_after}`,
    );
    expect(page.items.map((item) => item.type)).toEqual([
      'credential.created',
      'credential.expiring',
    ]);
    expect(page.items[1]?.data).toMatchObject({
      threshold: 3,
      days_left: 3,
      severity: 'critical',
      credential: { app: 'github' },
    });
  });
});
