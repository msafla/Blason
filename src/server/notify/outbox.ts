import { randomUUID } from 'node:crypto';
import { GROUP_ABOVE } from '../../shared/limits';
import type { CivilDate } from '../../shared/schemas';
import { secret } from '../auth/config';
import { isLoopbackUrl } from '../config';
import { withRegistryMutation } from '../db/database';
import { diffDays } from '../domain/civil-date';
import { listCredentials } from '../domain/credentials';
import { type ConnectorRow, channelFor, credentialBrief } from '../engine/alerts';
import { EgressError } from '../http/egress';
import type { Runtime } from '../runtime';
import {
  type AlertMessage,
  formatAlert,
  formatDigest,
  formatGroup,
  formatTest,
  type SendOutcome,
  type SlackMessage,
  sendSlack,
} from './slack';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Waits after each failure; the last one repeats while the outage lasts. */
const BACKOFF = [MINUTE, 5 * MINUTE, 30 * MINUTE, 2 * HOUR, 6 * HOUR, 12 * HOUR];
const GIVE_UP_AFTER = 7 * 24 * HOUR;
const TARGET_INTERVAL_MS = 1000;

type Row = {
  id: string;
  dedupe_key: string;
  kind: 'alert' | 'digest' | 'test';
  alert_id: string | null;
  connector_id: string;
  target: string;
  attempts: number;
  created_at: string;
};
type Job = { rows: Row[]; message: SlackMessage; connector: ConnectorRow; token: string | null };
export type FlushStep = 'prepared' | 'answered' | 'ledgered' | 'recorded';

/** Reads a connector secret at each use, so a renewed token file is picked up at once. */
export function connectorToken(rt: Runtime, name: string): string | null {
  try {
    return secret(rt.env, name);
  } catch {
    return null;
  }
}

export function publicLinkBase(rt: Runtime): string | null {
  return isLoopbackUrl(new URL(rt.config.publicUrl)) ? null : rt.config.publicUrl;
}

/**
 * Transactional outbox. Rows are written with the alert; this class sends them
 * later, one message per second and per channel, and survives a crash at any
 * step: at worst Slack receives a message twice, never does one vanish.
 */
export class Outbox {
  private readonly lastSent = new Map<string, number>();
  private running: Promise<boolean> | null = null;
  /** Test hook: throws to simulate a crash after a step. */
  onStep: (step: FlushStep) => void = () => undefined;

  constructor(private readonly rt: Runtime) {}

  /** Sends what is due. Resolves to true when more messages are waiting for their turn. */
  flush(): Promise<boolean> {
    this.running ??= this.pass().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async pass(): Promise<boolean> {
    let more = false;
    const failed = new Set<string>();
    for (const { connector_id, target } of this.destinations()) {
      if (failed.has(connector_id)) continue;
      const now = this.rt.clock.monotonicMs();
      if (now - (this.lastSent.get(target) ?? Number.NEGATIVE_INFINITY) < TARGET_INTERVAL_MS) {
        more = true;
        continue;
      }
      const job = await this.rt.gate.runExclusive(() => this.prepare(connector_id, target));
      if (!job) continue;
      this.onStep('prepared');
      const outcome = await this.send(job);
      this.onStep('answered');
      await this.rt.gate.runExclusive(() => this.settle(job, outcome));
      this.onStep('recorded');
      if (outcome.kind === 'sent') more ||= this.hasDue(connector_id, target);
      else if (outcome.kind !== 'dead' || outcome.scope === 'connector') failed.add(connector_id);
      else more ||= this.hasDue(connector_id, target);
    }
    return more;
  }

  private destinations(): { connector_id: string; target: string }[] {
    return this.rt.db.db
      .prepare(
        `SELECT d.connector_id, d.target FROM deliveries d
           JOIN connectors c ON c.id = d.connector_id AND c.enabled = 1
          WHERE d.state = 'pending' AND d.next_attempt_at <= ?
          GROUP BY d.connector_id, d.target ORDER BY MIN(d.created_at)`,
      )
      .all(this.rt.clock.nowUtc()) as { connector_id: string; target: string }[];
  }

  private hasDue(connectorId: string, target: string): boolean {
    return this.dueRows(connectorId, target).length > 0;
  }

  private dueRows(connectorId: string, target: string | null): Row[] {
    return this.rt.db.db
      .prepare(
        `SELECT id, dedupe_key, kind, alert_id, connector_id, target, attempts, created_at
           FROM deliveries WHERE state = 'pending' AND connector_id = @connectorId
            AND (@target IS NULL OR target = @target) AND next_attempt_at <= @now
          ORDER BY kind = 'alert', created_at, rowid`,
      )
      .all({ connectorId, target, now: this.rt.clock.nowUtc() }) as Row[];
  }

  /** Last look before sending: drops what is settled, and what already left. */
  private prepare(connectorId: string, target: string): Job | null {
    const { db } = this.rt.db;
    const connector = db
      .prepare('SELECT * FROM connectors WHERE id = ? AND enabled = 1')
      .get(connectorId) as ConnectorRow | undefined;
    if (!connector) return null;
    const now = this.rt.clock.nowUtc();
    const setState = db.prepare(
      "UPDATE deliveries SET state = @state, sent_at = CASE WHEN @state = 'sent' THEN @now END WHERE id = @id",
    );
    const live: Row[] = [];
    for (const row of this.dueRows(connectorId, target)) {
      if (this.rt.ledger.has(row.dedupe_key)) setState.run({ id: row.id, state: 'sent', now });
      else if (row.kind === 'alert' && !this.stillTrue(row.alert_id as string)) {
        setState.run({ id: row.id, state: 'cancelled', now });
      } else live.push(row);
    }
    const [first] = live;
    if (!first) return null;
    const token = connectorToken(this.rt, connector.secret_env);
    if (first.kind === 'test') return { rows: [first], message: formatTest(), connector, token };
    if (first.kind === 'digest') {
      return { rows: [first], message: this.digest(connector, target), connector, token };
    }
    const today = this.rt.today();
    const base = publicLinkBase(this.rt);
    const messages = (rows: Row[]) =>
      rows.map((row) => this.describe(row.alert_id as string, today));
    return live.length > GROUP_ABOVE
      ? { rows: live, message: formatGroup(messages(live), base), connector, token }
      : {
          rows: [first],
          message: formatAlert(this.describe(first.alert_id as string, today), base),
          connector,
          token,
        };
  }

  private stillTrue(alertId: string): boolean {
    return (
      this.rt.db.db
        .prepare(
          `SELECT 1 FROM alerts al JOIN credential_versions v ON v.id = al.version_id
             JOIN credentials c ON c.id = v.credential_id
            WHERE al.id = ? AND al.state <> 'resolved' AND c.status = 'active' AND v.state <> 'revoked'`,
        )
        .get(alertId) !== undefined
    );
  }

  private describe(alertId: string, today: CivilDate): AlertMessage {
    const { db } = this.rt.db;
    const row = db
      .prepare(
        `SELECT al.kind, al.severity, al.due_on, c.id AS credential_id, c.name, c.environment,
                a.label AS app, p.name AS project, t.name AS team,
                o.display_name AS owner_name, o.slack_user_id AS owner_slack,
                b.display_name AS backup_name, b.slack_user_id AS backup_slack
           FROM alerts al JOIN credential_versions v ON v.id = al.version_id
           JOIN credentials c ON c.id = v.credential_id JOIN apps a ON a.id = c.app_id
           JOIN projects p ON p.id = c.project_id JOIN teams t ON t.id = c.team_id
           LEFT JOIN people o ON o.id = c.owner_id AND o.status = 'active'
           LEFT JOIN people b ON b.id = c.backup_owner_id AND b.status = 'active'
          WHERE al.id = ?`,
      )
      .get(alertId) as Omit<AlertMessage, 'owner' | 'backup' | 'permissions' | 'days_left'> &
      Record<'owner_name' | 'owner_slack' | 'backup_name' | 'backup_slack', string | null>;
    return {
      ...row,
      days_left: diffDays(row.due_on, today),
      owner: row.owner_name ? { name: row.owner_name, slack: row.owner_slack } : null,
      backup: row.backup_name ? { name: row.backup_name, slack: row.backup_slack } : null,
      permissions: db
        .prepare(
          'SELECT permission, level FROM credential_permissions WHERE credential_id = ? ORDER BY permission',
        )
        .all(row.credential_id) as AlertMessage['permissions'],
    };
  }

  private digest(connector: ConnectorRow, target: string): SlackMessage {
    const teams = (
      this.rt.db.db
        .prepare(
          "SELECT id, name, slack_channel_id FROM teams WHERE status = 'active' ORDER BY name",
        )
        .all() as { id: string; name: string; slack_channel_id: string | null }[]
    ).filter(
      (team) =>
        (!connector.team_id || connector.team_id === team.id) &&
        channelFor(connector, team.slack_channel_id) === target,
    );
    const attention: { name: string; app: string; environment: string; days_left: number }[] = [];
    let total = 0;
    let revoke_pending = 0;
    let unowned = 0;
    for (const team of teams) {
      const page = (page: number) =>
        listCredentials(this.rt, { team: team.id }, { page, page_size: 100 });
      for (let number = 1, seen = 0; ; number += 1) {
        const { items, total: size } = page(number);
        for (const item of items) {
          if (item.revoke_pending) revoke_pending += 1;
          if (item.unowned) unowned += 1;
          if (item.days_left !== null && item.days_left <= 30) {
            attention.push({
              name: item.name,
              app: item.app.label,
              environment: item.environment,
              days_left: item.days_left,
            });
          }
        }
        seen += items.length;
        if (items.length === 0 || seen >= size) {
          total += size;
          break;
        }
      }
    }
    attention.sort((a, b) => a.days_left - b.days_left);
    return formatDigest({
      date: this.rt.today(),
      teams: teams.map((team) => team.name),
      total,
      attention,
      revoke_pending,
      unowned,
    });
  }

  private async send(job: Job): Promise<SendOutcome> {
    if (!job.token) return { kind: 'dead', code: 'secret_missing', scope: 'connector' };
    const target = job.rows[0]?.target as string;
    this.lastSent.set(target, this.rt.clock.monotonicMs());
    try {
      return await sendSlack(this.rt.transport, job.token, target, job.message);
    } catch (error) {
      if (!(error instanceof EgressError)) throw error;
      return { kind: 'retry', code: error.code };
    }
  }

  private settle(job: Job, outcome: SendOutcome): void {
    const now = this.rt.clock.nowUtc();
    const { db } = this.rt.db;
    if (outcome.kind === 'sent') {
      // Ledger first: a crash between the two writes must not resend.
      this.rt.ledger.record(
        job.rows.map((row) => row.dedupe_key),
        now,
      );
      this.onStep('ledgered');
      const messageId = randomUUID();
      db.transaction(() => {
        for (const row of job.rows) {
          db.prepare(
            `UPDATE deliveries SET state = 'sent', sent_at = ?, message_id = ?, last_error_code = NULL,
               attempts = attempts + 1 WHERE id = ?`,
          ).run(now, messageId, row.id);
        }
        // Slack answers again: what was waiting for its next try leaves now.
        db.prepare(
          `UPDATE deliveries SET next_attempt_at = @now
            WHERE state = 'pending' AND connector_id = @connector AND attempts > 0 AND next_attempt_at > @now`,
        ).run({ now, connector: job.connector.id });
      })();
      return;
    }
    withRegistryMutation(this.rt, (tx) => {
      if (job.rows[0]?.kind === 'test') {
        // A failed test is an answer to the person who asked, not a lost alert.
        tx.db
          .prepare(
            "UPDATE deliveries SET state = 'cancelled', last_error_code = ?, attempts = 1 WHERE id = ?",
          )
          .run(outcome.code, job.rows[0].id);
        return;
      }
      if (outcome.kind === 'wait') {
        const until = new Date(Date.parse(now) + outcome.seconds * 1000).toISOString();
        tx.db
          .prepare(
            `UPDATE deliveries SET next_attempt_at = @until, last_error_code = @code
              WHERE state = 'pending' AND connector_id = @connector AND next_attempt_at < @until`,
          )
          .run({ until, code: outcome.code, connector: job.connector.id });
        return;
      }
      // An outage or a refused token concerns every message of the connector.
      const everyRow = outcome.kind === 'retry' || outcome.scope === 'connector';
      const rows = everyRow ? this.dueRows(job.connector.id, null) : job.rows;
      for (const row of rows) {
        const expired = Date.parse(row.created_at) + GIVE_UP_AFTER <= Date.parse(now);
        if (outcome.kind === 'retry' && !expired) {
          const wait = BACKOFF[Math.min(row.attempts, BACKOFF.length - 1)] as number;
          tx.db
            .prepare(
              'UPDATE deliveries SET attempts = attempts + 1, next_attempt_at = ?, last_error_code = ? WHERE id = ?',
            )
            .run(new Date(Date.parse(now) + wait).toISOString(), outcome.code, row.id);
          continue;
        }
        const { changes } = tx.db
          .prepare(
            `UPDATE deliveries SET state = 'dead', attempts = attempts + 1, last_error_code = ?
              WHERE id = ? AND state = 'pending'`,
          )
          .run(outcome.code, row.id);
        // A backup restored during the call may have removed the row.
        if (changes === 0) continue;
        const credential = row.alert_id
          ? (tx.db
              .prepare(
                `SELECT v.credential_id AS id FROM alerts al JOIN credential_versions v ON v.id = al.version_id
                  WHERE al.id = ?`,
              )
              .get(row.alert_id) as { id: string })
          : null;
        tx.emit('delivery.dead', {
          delivery_id: row.id,
          kind: row.kind,
          alert_id: row.alert_id,
          connector: job.connector.name,
          target: row.target,
          error: outcome.code,
          ...(credential ? { credential: credentialBrief(tx.db, credential.id) } : {}),
        });
      }
    });
  }

  /** Sends one message at once, outside the queue order: the test button. */
  async sendNow(deliveryId: string): Promise<void> {
    await this.running;
    const row = this.rt.db.db
      .prepare(
        `SELECT id, dedupe_key, kind, alert_id, connector_id, target, attempts, created_at
           FROM deliveries WHERE id = ? AND state = 'pending'`,
      )
      .get(deliveryId) as Row | undefined;
    if (!row) return;
    const connector = this.rt.db.db
      .prepare('SELECT * FROM connectors WHERE id = ?')
      .get(row.connector_id) as ConnectorRow;
    const job: Job = {
      rows: [row],
      message: formatTest(),
      connector,
      token: connectorToken(this.rt, connector.secret_env),
    };
    const outcome = await this.send(job);
    await this.rt.gate.runExclusive(() => this.settle(job, outcome));
  }
}
