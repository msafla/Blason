import type { CivilDate } from '../../shared/schemas';
import { localMoment, weekdayOf } from '../clock';
import { type Tx, withRegistryMutation } from '../db/database';
import { addDays, diffDays } from '../domain/civil-date';
import { expireProposals } from '../mcp/proposals';
import type { Outbox } from '../notify/outbox';
import type { Runtime } from '../runtime';
import {
  type ConnectorRow,
  channelFor,
  enqueueMissing,
  evaluateAll,
  insertDelivery,
} from './alerts';

type Settings = { alert_time: string; timezone: string; digest_weekday: number | null };

function settingsOf(rt: Runtime): Settings {
  return rt.db.db
    .prepare('SELECT alert_time, timezone, digest_weekday FROM alert_settings WHERE id = 1')
    .get() as Settings;
}

/** Last day whose run should already have happened: today after the set time, else yesterday. */
export function lastDueDay(rt: Runtime): CivilDate {
  const { alert_time, timezone } = settingsOf(rt);
  const now = localMoment(rt.clock.nowUtc(), timezone);
  return now.time >= alert_time ? now.date : addDays(now.date, -1);
}

export function lastTickOn(rt: Runtime): CivilDate | null {
  return (
    rt.db.db.prepare('SELECT last_tick_on FROM scheduler_state WHERE id = 1').get() as {
      last_tick_on: string | null;
    }
  ).last_tick_on;
}

/** One digest per channel when a digest day passed since the previous run. */
function enqueueDigests(tx: Tx, previous: CivilDate | null, day: CivilDate, weekday: number): void {
  const span = previous ? Math.min(diffDays(day, previous), 7) : 1;
  const days = Array.from({ length: Math.max(span, 0) }, (_, back) => addDays(day, -back));
  const date = days.find((candidate) => weekdayOf(candidate) === weekday);
  if (!date) return;
  tx.db
    .prepare(
      "UPDATE deliveries SET state = 'cancelled' WHERE kind = 'digest' AND state = 'pending'",
    )
    .run();
  const connectors = tx.db
    .prepare('SELECT * FROM connectors WHERE enabled = 1')
    .all() as ConnectorRow[];
  const teams = tx.db
    .prepare("SELECT id, slack_channel_id FROM teams WHERE status = 'active'")
    .all() as {
    id: string;
    slack_channel_id: string | null;
  }[];
  for (const connector of connectors) {
    const channels = new Set(
      teams
        .filter((team) => !connector.team_id || connector.team_id === team.id)
        .map((team) => channelFor(connector, team.slack_channel_id)),
    );
    if (connector.target) channels.add(connector.target);
    for (const target of channels) {
      if (!target) continue;
      insertDelivery(tx, {
        dedupe_key: `digest:${date}:${target}`,
        kind: 'digest',
        alert_id: null,
        connector_id: connector.id,
        target,
      });
    }
  }
}

/**
 * Daily run. Called every minute and at start: a day missed while the machine
 * was off is caught up at once, with one alert per key at most.
 */
export function tick(rt: Runtime): boolean {
  const previous = lastTickOn(rt);
  const day = lastDueDay(rt);
  if (previous !== null && previous >= day) return false;
  withRegistryMutation(rt, (tx) => {
    evaluateAll(tx);
    enqueueMissing(tx);
    const { digest_weekday } = settingsOf(rt);
    if (digest_weekday !== null) enqueueDigests(tx, previous, day, digest_weekday);
    // A long outage must not leave messages waiting for a 12-hour retry.
    tx.db
      .prepare(
        "UPDATE deliveries SET next_attempt_at = @now WHERE state = 'pending' AND next_attempt_at > @now",
      )
      .run({ now: tx.nowUtc });
    tx.db.prepare('DELETE FROM idempotency_keys WHERE expires_at <= ?').run(tx.nowUtc);
    tx.db
      .prepare(
        "UPDATE import_runs SET status = 'expired', sheets_json = '[]', preview_json = NULL WHERE status IN ('uploaded','preview') AND expires_at <= ?",
      )
      .run(tx.nowUtc);
    expireProposals(tx.db, tx.nowUtc);
    tx.db
      .prepare('UPDATE scheduler_state SET last_tick_on = ?, last_tick_at = ? WHERE id = 1')
      .run(day, tx.nowUtc);
  });
  rt.wakeOutbox();
  return true;
}

const MINUTE = 60_000;

/** Background work of a running instance: the minute timer and the message queue. */
export function startWorker(rt: Runtime, outbox: Outbox): () => void {
  let stopped = false;
  let pending: NodeJS.Timeout | null = null;

  const report = (where: string) => (error: unknown) => {
    process.stderr.write(`${where}_failed ${(error as Error).name}\n`);
  };
  const flushSoon = (delay: number) => {
    if (stopped || pending) return;
    pending = setTimeout(() => {
      pending = null;
      outbox
        .flush()
        .then((more) => more && flushSoon(1000))
        .catch(report('outbox'));
    }, delay);
  };
  const minute = () => {
    rt.gate
      .runExclusive(() => tick(rt))
      .catch(report('scheduler'))
      .finally(() => flushSoon(0));
  };
  rt.wakeOutbox = () => flushSoon(50);
  minute();
  const timer = setInterval(minute, MINUTE);
  return () => {
    stopped = true;
    clearInterval(timer);
    if (pending) clearTimeout(pending);
    rt.wakeOutbox = () => undefined;
  };
}
