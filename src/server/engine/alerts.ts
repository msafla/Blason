import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { ACK_MAX_DAYS } from '../../shared/limits';
import {
  type AlertDto,
  type CivilDate,
  type EventType,
  type Page,
  type PolicyDto,
  type Recipient,
  SEVERITIES,
  type Severity,
  type Threshold,
} from '../../shared/schemas';
import { localMoment } from '../clock';
import { type Tx, withRegistryMutation } from '../db/database';
import { diffDays } from '../domain/civil-date';
import { AppError } from '../http/errors';
import type { Runtime } from '../runtime';
import { reachedThreshold } from './expiry';

type AlertKind = 'expiry' | 'review' | 'revoke';

type Watched = {
  version_id: string;
  credential_id: string;
  state: 'current' | 'superseded';
  issued_on: CivilDate;
  expires_on: CivilDate | null;
  review_on: CivilDate | null;
  revoke_by: CivilDate | null;
  due_set_on: CivilDate;
  alert_episode: string;
  policy_id: string;
};

type Policy = Pick<PolicyDto, 'id' | 'thresholds' | 'repeat_expired_days'>;

const WATCHED = `SELECT v.id AS version_id, v.credential_id, v.state, v.issued_on, v.expires_on,
    v.review_on, v.revoke_by, v.due_set_on, v.alert_episode, COALESCE(c.alert_policy_id, d.id) AS policy_id
  FROM credential_versions v
  JOIN credentials c ON c.id = v.credential_id AND c.status = 'active'
  JOIN alert_policies d ON d.is_default = 1
 WHERE v.state <> 'revoked'`;

function loadPolicies(db: Database.Database): Map<string, Policy> {
  const rows = db
    .prepare('SELECT id, thresholds_json, repeat_expired_days FROM alert_policies')
    .all() as { id: string; thresholds_json: string; repeat_expired_days: number }[];
  return new Map(
    rows.map((row) => [
      row.id,
      {
        id: row.id,
        thresholds: JSON.parse(row.thresholds_json) as Threshold[],
        repeat_expired_days: row.repeat_expired_days,
      },
    ]),
  );
}

/** Which date matters, and since when it was set (a short delay skips the far thresholds). */
function dueOf(row: Watched): { kind: AlertKind; dueOn: CivilDate; since: CivilDate } {
  if (row.state === 'superseded') {
    return { kind: 'revoke', dueOn: row.revoke_by as CivilDate, since: row.due_set_on };
  }
  return row.expires_on
    ? { kind: 'expiry', dueOn: row.expires_on, since: row.issued_on }
    : { kind: 'review', dueOn: row.review_on as CivilDate, since: row.due_set_on };
}

type Raised = { kind: AlertKind; dueOn: CivilDate; threshold: number };

/** The alert that must be raised now for this version, or null when there is nothing new to say. */
function nextAlert(
  db: Database.Database,
  row: Watched,
  policy: Policy,
  today: CivilDate,
  timezone: string,
): Raised | null {
  const { kind, dueOn, since } = dueOf(row);
  const threshold = reachedThreshold(
    since,
    dueOn,
    today,
    policy.thresholds.map((item) => item.days),
    policy.repeat_expired_days,
  );
  if (threshold === null) return null;
  const known = db
    .prepare(
      `SELECT threshold, state, updated_at FROM alerts
        WHERE version_id = ? AND kind = ? AND due_on = ? AND episode = ?`,
    )
    .all(row.version_id, kind, dueOn, row.alert_episode) as {
    threshold: number;
    state: string;
    updated_at: string;
  }[];
  if (known.some((alert) => alert.threshold === threshold)) return null;
  // Someone took charge of the expired key: no weekly repeat, for 14 days at most.
  const silenced = known.some(
    (alert) =>
      alert.threshold < 0 &&
      alert.state === 'acknowledged' &&
      diffDays(today, localMoment(alert.updated_at, timezone).date) < ACK_MAX_DAYS,
  );
  return threshold < -1 && silenced ? null : { kind, dueOn, threshold };
}

function severityOf(policy: Policy, threshold: number): Severity {
  return policy.thresholds.find((item) => item.days === threshold)?.severity ?? 'critical';
}

function recipientsOf(policy: Policy, threshold: number): Recipient[] {
  return (
    policy.thresholds.find((item) => item.days === threshold)?.notify ?? [
      'channel',
      'owner',
      'backup',
    ]
  );
}

const EVENT: Record<AlertKind, EventType> = {
  expiry: 'credential.expiring',
  review: 'credential.review_due',
  revoke: 'credential.revoke_due',
};

/** Compact description of a key, used in events and alert lists. */
export function credentialBrief(db: Database.Database, id: string) {
  return db
    .prepare(
      `SELECT c.id, c.name, c.environment, a.slug AS app, p.slug AS project, t.slug AS team,
              o.display_name AS owner
         FROM credentials c JOIN apps a ON a.id = c.app_id JOIN projects p ON p.id = c.project_id
         JOIN teams t ON t.id = c.team_id LEFT JOIN people o ON o.id = c.owner_id
        WHERE c.id = ?`,
    )
    .get(id) as AlertDto['credential'];
}

/** Closes the alerts of a version and withdraws the messages that did not leave yet. */
export function closeAlerts(tx: Tx, versionId: string, kind?: AlertKind): void {
  const params = { version: versionId, kind: kind ?? null, now: tx.nowUtc };
  tx.db
    .prepare(
      `UPDATE deliveries SET state = 'cancelled' WHERE state = 'pending' AND alert_id IN
         (SELECT id FROM alerts WHERE version_id = @version AND (@kind IS NULL OR kind = @kind))`,
    )
    .run({ version: versionId, kind: kind ?? null });
  tx.db
    .prepare(
      `UPDATE alerts SET state = 'resolved', updated_at = @now
        WHERE version_id = @version AND state <> 'resolved' AND (@kind IS NULL OR kind = @kind)`,
    )
    .run(params);
}

function raise(tx: Tx, row: Watched, policy: Policy, alert: Raised): void {
  // One live alert per due date: the new one replaces the previous threshold.
  closeAlerts(tx, row.version_id, alert.kind);
  const id = randomUUID();
  const severity = severityOf(policy, alert.threshold);
  tx.db
    .prepare(
      `INSERT INTO alerts
         (id, version_id, kind, threshold, episode, due_on, severity, state, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
    )
    .run(
      id,
      row.version_id,
      alert.kind,
      alert.threshold,
      row.alert_episode,
      alert.dueOn,
      severity,
      tx.nowUtc,
      tx.nowUtc,
    );
  const type =
    alert.kind === 'expiry' && alert.threshold < 0 ? 'credential.expired' : EVENT[alert.kind];
  tx.emit(type, {
    alert_id: id,
    severity,
    threshold: alert.threshold,
    days_left: diffDays(alert.dueOn, tx.today),
    due_on: alert.dueOn,
    credential: credentialBrief(tx.db, row.credential_id),
  });
  enqueue(tx, id, policy);
}

function evaluate(tx: Tx, rows: Watched[]): number {
  const policies = loadPolicies(tx.db);
  const timezone = tx.rt.timezone();
  let raised = 0;
  for (const row of rows) {
    const policy = policies.get(row.policy_id) as Policy;
    const alert = nextAlert(tx.db, row, policy, tx.today, timezone);
    if (!alert) continue;
    raise(tx, row, policy, alert);
    raised += 1;
  }
  if (raised > 0) tx.rt.wakeOutbox();
  return raised;
}

export function evaluateAll(tx: Tx): number {
  return evaluate(tx, tx.db.prepare(WATCHED).all() as Watched[]);
}

export function evaluateCredential(tx: Tx, credentialId: string): number {
  return evaluate(tx, tx.db.prepare(`${WATCHED} AND c.id = ?`).all(credentialId) as Watched[]);
}

/** Alerts that would leave with this policy; nothing is written. */
export function previewPolicy(rt: Runtime, policy: Policy) {
  const { db } = rt.db;
  const today = rt.today();
  const timezone = rt.timezone();
  const by_severity: Record<Severity, number> = { info: 0, warning: 0, critical: 0 };
  const sample: { credential_id: string; name: string; threshold: number }[] = [];
  let alerts = 0;
  for (const row of db.prepare(WATCHED).all() as Watched[]) {
    if (row.policy_id !== policy.id) continue;
    const alert = nextAlert(db, row, policy, today, timezone);
    if (!alert) continue;
    alerts += 1;
    by_severity[severityOf(policy, alert.threshold)] += 1;
    if (sample.length < 20) {
      const { name } = credentialBrief(db, row.credential_id);
      sample.push({ credential_id: row.credential_id, name, threshold: alert.threshold });
    }
  }
  return { alerts, by_severity, sample };
}

// --- Outbox rows ---------------------------------------------------------------

/** Identity of a message: same alert, same recipient, whatever the connector. */
export function dedupeKey(parts: {
  version_id: string;
  kind: string;
  due_on: string;
  threshold: number;
  episode: string;
  target: string;
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        parts.version_id,
        parts.kind,
        parts.due_on,
        parts.threshold,
        parts.episode,
        parts.target,
      ]),
    )
    .digest('hex');
}

export type ConnectorRow = {
  id: string;
  name: string;
  enabled: number;
  secret_env: string;
  target: string | null;
  team_id: string | null;
  min_severity: Severity;
};

/** A connector bound to a team uses its own channel first; a shared one, the team's. */
export function channelFor(connector: ConnectorRow, teamChannel: string | null): string | null {
  return connector.team_id ? (connector.target ?? teamChannel) : (teamChannel ?? connector.target);
}

export function insertDelivery(
  tx: Tx,
  row: {
    dedupe_key: string;
    kind: 'alert' | 'digest' | 'test';
    alert_id: string | null;
    connector_id: string;
    target: string;
  },
): string | null {
  const id = randomUUID();
  const inserted = tx.db
    .prepare(
      `INSERT OR IGNORE INTO deliveries
         (id, dedupe_key, kind, alert_id, connector_id, target, state, next_attempt_at, created_at)
       VALUES (@id, @dedupe_key, @kind, @alert_id, @connector_id, @target, 'pending', @now, @now)`,
    )
    .run({ ...row, id, now: tx.nowUtc }).changes;
  return inserted > 0 ? id : null;
}

function enqueue(tx: Tx, alertId: string, policy: Policy): number {
  const alert = tx.db
    .prepare(
      `SELECT al.*, c.team_id, t.slack_channel_id,
              CASE WHEN o.status = 'active' THEN o.slack_user_id END AS owner_slack,
              CASE WHEN b.status = 'active' THEN b.slack_user_id END AS backup_slack
         FROM alerts al JOIN credential_versions v ON v.id = al.version_id
         JOIN credentials c ON c.id = v.credential_id JOIN teams t ON t.id = c.team_id
         LEFT JOIN people o ON o.id = c.owner_id LEFT JOIN people b ON b.id = c.backup_owner_id
        WHERE al.id = ?`,
    )
    .get(alertId) as {
    version_id: string;
    kind: string;
    due_on: string;
    threshold: number;
    episode: string;
    severity: Severity;
    team_id: string;
    slack_channel_id: string | null;
    owner_slack: string | null;
    backup_slack: string | null;
  };
  const connectors = tx.db
    .prepare(
      'SELECT * FROM connectors WHERE enabled = 1 AND (team_id IS NULL OR team_id = ?) ORDER BY team_id IS NULL, name',
    )
    .all(alert.team_id) as ConnectorRow[];
  const recipients = recipientsOf(policy, alert.threshold);
  let count = 0;
  for (const connector of connectors) {
    if (SEVERITIES.indexOf(alert.severity) < SEVERITIES.indexOf(connector.min_severity)) continue;
    const targets: Record<Recipient, string | null> = {
      channel: channelFor(connector, alert.slack_channel_id),
      owner: alert.owner_slack,
      backup: alert.backup_slack,
    };
    for (const recipient of recipients) {
      const target = targets[recipient];
      if (!target) continue;
      const id = insertDelivery(tx, {
        dedupe_key: dedupeKey({ ...alert, target }),
        kind: 'alert',
        alert_id: alertId,
        connector_id: connector.id,
        target,
      });
      if (id) count += 1;
    }
  }
  return count;
}

/** Open alerts raised before any destination existed get their messages now. */
export function enqueueMissing(tx: Tx): void {
  const policies = loadPolicies(tx.db);
  const rows = tx.db
    .prepare(
      `SELECT al.id, COALESCE(c.alert_policy_id, d.id) AS policy_id
         FROM alerts al JOIN credential_versions v ON v.id = al.version_id
         JOIN credentials c ON c.id = v.credential_id AND c.status = 'active'
         JOIN alert_policies d ON d.is_default = 1
        WHERE al.state = 'open' AND NOT EXISTS (SELECT 1 FROM deliveries x WHERE x.alert_id = al.id)`,
    )
    .all() as { id: string; policy_id: string }[];
  let count = 0;
  for (const row of rows) count += enqueue(tx, row.id, policies.get(row.policy_id) as Policy);
  if (count > 0) tx.rt.wakeOutbox();
}

// --- Reading and acknowledging ------------------------------------------------------

type AlertRow = Omit<AlertDto, 'credential' | 'deliveries' | 'days_left'> & {
  credential_id: string;
  pending: number;
  sent: number;
  dead: number;
};

const ALERT_FROM = `FROM alerts al JOIN credential_versions v ON v.id = al.version_id
  JOIN credentials c ON c.id = v.credential_id JOIN teams t ON t.id = c.team_id`;
const countState = (state: string) =>
  `(SELECT COUNT(*) FROM deliveries d WHERE d.alert_id = al.id AND d.state = '${state}') AS ${state}`;
const ALERT_COLUMNS = `al.id, al.kind, al.threshold, al.severity, al.state, al.due_on,
  al.acknowledged_by, al.created_at, al.updated_at, v.version_no, c.id AS credential_id,
  ${countState('pending')}, ${countState('sent')}, ${countState('dead')}`;

function toAlertDto(rt: Runtime, today: CivilDate, row: AlertRow): AlertDto {
  const { credential_id, pending, sent, dead, ...alert } = row;
  return {
    ...alert,
    days_left: diffDays(row.due_on, today),
    credential: credentialBrief(rt.db.db, credential_id),
    deliveries: { pending, sent, dead },
  };
}

export function listAlerts(
  rt: Runtime,
  query: {
    page: number;
    page_size: number;
    state?: string | undefined;
    severity?: string | undefined;
    team?: string | undefined;
  },
): Page<AlertDto> {
  const params = {
    state: query.state ?? null,
    severity: query.severity ?? null,
    team: query.team ?? null,
  };
  const where = `WHERE (@state IS NULL OR al.state = @state)
    AND (@severity IS NULL OR al.severity = @severity)
    AND (@team IS NULL OR t.id = @team OR t.slug = @team)`;
  const total = (
    rt.db.db.prepare(`SELECT COUNT(*) AS n ${ALERT_FROM} ${where}`).get(params) as {
      n: number;
    }
  ).n;
  const rows = rt.db.db
    .prepare(
      `SELECT ${ALERT_COLUMNS} ${ALERT_FROM} ${where}
        ORDER BY al.state = 'resolved', al.due_on, al.created_at DESC, al.id LIMIT @limit OFFSET @offset`,
    )
    .all({
      ...params,
      limit: query.page_size,
      offset: (query.page - 1) * query.page_size,
    }) as AlertRow[];
  const today = rt.today();
  return {
    items: rows.map((row) => toAlertDto(rt, today, row)),
    page: query.page,
    page_size: query.page_size,
    total,
  };
}

export function getAlert(rt: Runtime, id: string): AlertDto {
  const row = rt.db.db.prepare(`SELECT ${ALERT_COLUMNS} ${ALERT_FROM} WHERE al.id = ?`).get(id) as
    | AlertRow
    | undefined;
  if (!row) throw new AppError(404, 'not_found', 'No such alert');
  return toAlertDto(rt, rt.today(), row);
}

export function acknowledgeAlert(rt: Runtime, id: string, actor: string): AlertDto {
  return withRegistryMutation(rt, (tx) => {
    const before = getAlert(rt, id);
    if (before.state === 'acknowledged') return before;
    if (before.state === 'resolved') {
      throw new AppError(409, 'alert_resolved', 'This alert is already closed');
    }
    tx.db
      .prepare(
        "UPDATE alerts SET state = 'acknowledged', acknowledged_by = ?, updated_at = ? WHERE id = ?",
      )
      .run(actor, tx.nowUtc, id);
    const after = getAlert(rt, id);
    tx.audit({
      entity_type: 'alert',
      entity_id: id,
      credential_id: before.credential.id,
      action: 'acknowledged',
      before: { state: before.state },
      after: { state: after.state, threshold: after.threshold, acknowledged_by: actor },
    });
    tx.emit('alert.acknowledged', {
      alert_id: id,
      severity: after.severity,
      threshold: after.threshold,
      days_left: after.days_left,
      due_on: after.due_on,
      acknowledged_by: actor,
      credential: after.credential,
    });
    return after;
  });
}
