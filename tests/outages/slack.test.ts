import { afterEach, describe, expect, it, vi } from 'vitest';
import { networkTransport, postJson } from '../../src/server/http/egress';
import type { FlushStep } from '../../src/server/notify/outbox';
import type { DeliveryDto } from '../../src/shared/schemas';
import type { Reply } from '../helpers/fake-slack';
import {
  connector,
  createHarness,
  createKey,
  type Harness,
  SLACK_TOKEN,
  seed,
  TODAY,
} from '../helpers/harness';

const HOUR = 3_600_000;

/** A key at D-3 with a channel, an owner and a backup: three messages to send. */
async function ready(reply?: Reply): Promise<Harness> {
  const h = await createHarness();
  await seed(h);
  await connector(h);
  if (reply) h.slack.reply = () => reply;
  await createKey(h, {}, { expires_on: '2026-12-25' });
  return h;
}
const states = async (h: Harness) =>
  (await h.deliveries()).map((row: DeliveryDto) => row.state).sort();
const channels = (h: Harness) => h.slack.delivered.map((call) => call.body.channel).sort();
const ALL = ['C0PLATEFORME', 'U0ALICE01', 'U0BRUNO01'];

/** What the minute timer does while nobody touches anything. */
async function hours(h: Harness, count: number): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    h.clock.advance(HOUR);
    await h.tick();
    await h.flush();
  }
}

describe('A7: Slack down for 24 hours', () => {
  it.each<[string, Reply]>([
    ['network cut', 'network'],
    ['HTTP 503', { status: 503, text: 'down' }],
    ['HTTP 200 without JSON', { status: 200, text: '<html>' }],
    ['ok: false, internal_error', { json: { ok: false, error: 'internal_error' } }],
  ])('%s: everything leaves at the return, once', async (_name, reply) => {
    const h = await ready(reply);
    await h.flush();
    await hours(h, 24);
    expect(h.slack.delivered).toEqual([]);
    expect(await states(h)).toEqual(expect.arrayContaining(['pending']));
    h.slack.reply = () => ({ json: { ok: true } });
    await hours(h, 13);
    // The next day brought the D-1/D-2 state: only what is still true leaves.
    expect(channels(h)).toEqual(ALL);
    expect((await states(h)).filter((state) => state === 'pending' || state === 'dead')).toEqual(
      [],
    );
  });

  it('gives up after seven days and says so in the feed', async () => {
    const h = await ready('network');
    // A key whose alert does not change for a week.
    const policy = (await h.items<{ id: string; revision: number }>('/alert-policies'))[0];
    await h.ok('PATCH', `/alert-policies/${policy?.id}`, {
      revision: policy?.revision,
      thresholds: [{ days: 40, severity: 'warning', notify: ['channel'] }],
    });
    await createKey(h, { name: 'Lente' }, { expires_on: '2027-01-30' });
    await hours(h, 8 * 24);
    const dead = await h.deliveries('&state=dead');
    expect(dead.length).toBeGreaterThan(0);
    expect(dead[0]?.last_error_code).toBe('network_error');
    const events = await h.ok<{ items: { type: string }[] }>('GET', '/events?after=0&limit=500');
    expect(events.items.map((item) => item.type)).toContain('delivery.dead');
    expect(await h.ok('GET', '/health')).toMatchObject({
      status: 'degraded',
      dead_deliveries: dead.length,
    });
    h.slack.reply = () => ({ json: { ok: true } });
    h.slack.clear();
    for (const row of dead) await h.ok('POST', `/deliveries/${row.id}/retry`);
    await h.flush();
    expect(await h.deliveries('&state=dead')).toEqual([]);
  });
});

describe('A8: refusals of Slack', () => {
  it('does not count 200 with ok: false as sent, and shows the dead message', async () => {
    const h = await ready({ json: { ok: false, error: 'channel_not_found' } });
    await h.flush();
    expect(await states(h)).toEqual(['dead', 'dead', 'dead']);
    expect((await h.alerts())[0]?.deliveries).toEqual({ pending: 0, sent: 0, dead: 3 });
    expect(await h.ok('GET', '/summary')).toMatchObject({ dead_deliveries: 3 });
  });

  it('stops at the first call when the token is revoked', async () => {
    const h = await ready({ json: { ok: false, error: 'token_revoked' } });
    await h.flush();
    expect(h.slack.calls).toHaveLength(1);
    expect(await states(h)).toEqual(['dead', 'dead', 'dead']);
  });

  it('waits as long as Slack asks after a 429, for every channel', async () => {
    const h = await ready({
      status: 429,
      json: { ok: false, error: 'ratelimited' },
      headers: { 'retry-after': '90' },
    });
    await h.flush();
    expect(h.slack.calls).toHaveLength(1);
    h.slack.reply = () => ({ json: { ok: true } });
    h.clock.advance(80_000);
    await h.flush();
    expect(h.slack.calls).toHaveLength(1);
    h.clock.advance(11_000);
    await h.flush();
    expect(channels(h)).toEqual(ALL);
    expect((await h.deliveries())[0]?.attempts).toBe(1);
  });
});

describe('A25: what is settled during the outage stays silent', () => {
  it.each(['rotate', 'delete', 'close', 'postpone'])('%s', async (action) => {
    const h = await ready('network');
    await h.flush();
    const [key] = await h.items<{ id: string }>('/credentials');
    const path = `/credentials/${key?.id}`;
    if (action === 'delete') await h.ok('DELETE', path);
    if (action === 'close') await h.ok('POST', `${path}/close`, { revision: 0, revoked_on: TODAY });
    if (action === 'postpone')
      await h.ok('PATCH', `${path}/versions/1`, { revision: 0, expires_on: '2027-12-01' });
    if (action === 'rotate') {
      await h.ok('POST', `${path}/rotate`, {
        revision: 0,
        version: { issued_on: TODAY, expires_on: '2027-12-22' },
        previous: { action: 'revoked', revoked_on: TODAY },
      });
    }
    h.slack.reply = () => ({ json: { ok: true } });
    await hours(h, 48);
    expect(h.slack.delivered).toEqual([]);
    expect(await states(h)).toEqual(['cancelled', 'cancelled', 'cancelled']);
  });
});

describe('crash at each step of a send', () => {
  const STEPS: [FlushStep, number][] = [
    ['prepared', 1],
    ['answered', 2], // Slack has it, BLASON does not know: the only case of a double.
    ['ledgered', 1],
    ['recorded', 1],
  ];
  it.each(STEPS)('%s: nothing is lost after a restart', async (step, copies) => {
    const h = await ready();
    let armed = true;
    h.outbox.onStep = (reached) => {
      if (armed && reached === step) {
        armed = false;
        throw new Error('power cut');
      }
    };
    await expect(h.flush()).rejects.toThrow('power cut');
    const first = h.slack.delivered[0]?.body.channel;
    await h.close();

    const restarted = await createHarness({ dataDir: h.dataDir });
    restarted.clock.advance(60_000);
    await restarted.tick();
    await restarted.flush();
    const all = [...h.slack.delivered, ...restarted.slack.delivered].map(
      (call) => call.body.channel,
    );
    expect([...new Set(all)].sort()).toEqual(ALL);
    expect(all.length).toBe(ALL.length + copies - 1);
    if (step !== 'prepared' && step !== 'answered') {
      expect(restarted.slack.delivered.map((call) => call.body.channel)).not.toContain(first);
    }
    expect((await restarted.deliveries('&state=pending')).length).toBe(0);
  });

  it('a lost answer sends the message again rather than losing it', async () => {
    const h = await ready();
    let lost = false;
    h.slack.reply = () => {
      if (lost) return { json: { ok: true } };
      lost = true;
      return 'lost';
    };
    await h.flush();
    await hours(h, 1);
    expect([...new Set(channels(h))]).toEqual(ALL);
    expect(channels(h)).toHaveLength(4);
  });
});

describe('volume', () => {
  it('groups more than five alerts of one channel in one message', async () => {
    const h = await createHarness();
    await seed(h);
    for (let i = 0; i < 8; i += 1) {
      await createKey(
        h,
        { name: `Clé ${i}`, owner: null, backup_owner: null },
        { expires_on: '2026-12-25' },
      );
    }
    await connector(h);
    await h.flush();
    expect(h.slack.delivered).toHaveLength(1);
    expect(h.slack.delivered[0]?.body.text).toContain('8');
    expect(await states(h)).toEqual(Array(8).fill('sent'));
  });

  it('sends at most one message per second to one channel', async () => {
    const h = await createHarness();
    await seed(h);
    for (let i = 0; i < 3; i += 1) {
      await createKey(
        h,
        { name: `Clé ${i}`, owner: null, backup_owner: null },
        { expires_on: '2026-12-25' },
      );
    }
    await connector(h);
    expect(await h.outbox.flush()).toBe(true);
    expect(await h.outbox.flush()).toBe(true);
    expect(h.slack.delivered).toHaveLength(1);
    h.clock.advance(1000);
    await h.outbox.flush();
    expect(h.slack.delivered).toHaveLength(2);
  });
});

describe('A9, A10: outgoing connections', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('A9: opens none without an enabled connector', async () => {
    const h = await createHarness();
    await seed(h);
    await createKey(h, {}, { expires_on: '2026-12-25' });
    await h.day('2026-12-24');
    await h.ok('POST', '/diagnostics/run', { send_test: true });
    await h.ok('POST', '/connectors', { name: 'Slack', enabled: false });
    await h.day('2026-12-25');
    await h.ok('POST', '/diagnostics/run', {});
    expect(h.slack.calls).toEqual([]);
  });

  it('A10: refuses any host but slack.com, and any redirection', async () => {
    const reached: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      reached.push(url);
      expect(init.redirect).toBe('manual');
      return new Response('', { status: 302, headers: { location: 'https://evil.test/' } });
    });
    for (const url of [
      'https://evil.test/api/chat.postMessage',
      'http://slack.com/api/chat.postMessage',
      'https://slack.com.evil.test/api/x',
      'https://slack.com@evil.test/api/x',
      'https://slack.com:8443/api/x',
      'https://hooks.slack.com/services/x',
      'https://127.0.0.1/api/x',
      'not a url',
    ]) {
      await expect(postJson(networkTransport, url, 'x', {}), url).rejects.toThrow(
        'egress_host_refused',
      );
    }
    expect(reached).toEqual([]);
    await expect(
      postJson(networkTransport, 'https://slack.com/api/auth.test', 'x', {}),
    ).rejects.toThrow('redirect_refused');
    expect(reached).toHaveLength(1);
  });

  it('calls slack.com only, with the token in the header and nowhere else', async () => {
    const h = await ready();
    await h.flush();
    for (const call of h.slack.calls) {
      expect(call.url).toBe('https://slack.com/api/chat.postMessage');
      expect(call.token).toBe(SLACK_TOKEN);
      expect(JSON.stringify(call.body)).not.toContain(SLACK_TOKEN);
    }
    const page = JSON.stringify([await h.items('/connectors'), await h.deliveries()]);
    expect(page).not.toContain(SLACK_TOKEN);
  });
});
