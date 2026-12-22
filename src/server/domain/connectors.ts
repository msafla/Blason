import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type * as S from '../../shared/schemas';
import type { ConnectorDto, DeliveryDto, Page } from '../../shared/schemas';
import { bumpRevision, withRegistryMutation } from '../db/database';
import { type ConnectorRow, channelFor, enqueueMissing, insertDelivery } from '../engine/alerts';
import { AppError } from '../http/errors';
import { connectorToken } from '../notify/outbox';
import type { Runtime } from '../runtime';
import { resolveOptionalRef } from './refs';

type Row = ConnectorRow & {
  kind: 'slack';
  revision: number;
  created_at: string;
  updated_at: string;
  team_slug: string | null;
  team_name: string | null;
};

const SELECT = `SELECT x.*, t.slug AS team_slug, t.name AS team_name
  FROM connectors x LEFT JOIN teams t ON t.id = x.team_id`;

function toDto(rt: Runtime, row: Row): ConnectorDto {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    enabled: row.enabled === 1,
    secret_env: row.secret_env,
    secret_present: connectorToken(rt, row.secret_env) !== null,
    target: row.target,
    team: row.team_id
      ? { id: row.team_id, slug: String(row.team_slug), name: String(row.team_name) }
      : null,
    min_severity: row.min_severity,
    revision: row.revision,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function getConnector(rt: Runtime, id: string): ConnectorDto {
  const row = rt.db.db.prepare(`${SELECT} WHERE x.id = ?`).get(id) as Row | undefined;
  if (!row) throw new AppError(404, 'not_found', 'No such connector');
  return toDto(rt, row);
}

export function listConnectors(rt: Runtime, page: number, pageSize: number): Page<ConnectorDto> {
  const total = (rt.db.db.prepare('SELECT COUNT(*) AS n FROM connectors').get() as { n: number }).n;
  const rows = rt.db.db
    .prepare(`${SELECT} ORDER BY x.name LIMIT ? OFFSET ?`)
    .all(pageSize, (page - 1) * pageSize) as Row[];
  return { items: rows.map((row) => toDto(rt, row)), page, page_size: pageSize, total };
}

function assertNameFree(rt: Runtime, name: string | undefined, exceptId: string | null): void {
  if (name === undefined) return;
  if (
    rt.db.db.prepare('SELECT 1 FROM connectors WHERE name = ? AND id IS NOT ?').get(name, exceptId)
  ) {
    throw new AppError(409, 'name_taken', 'A connector already has this name', {
      name: ['name_taken'],
    });
  }
}

export function createConnector(
  rt: Runtime,
  input: z.output<typeof S.ConnectorCreateSchema>,
): ConnectorDto {
  return withRegistryMutation(rt, (tx) => {
    assertNameFree(rt, input.name, null);
    const id = randomUUID();
    tx.db
      .prepare(
        `INSERT INTO connectors
           (id, name, kind, enabled, secret_env, target, team_id, min_severity, created_at, updated_at)
         VALUES (?, ?, 'slack', ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.enabled ? 1 : 0,
        input.secret_env,
        input.target ?? null,
        resolveOptionalRef(tx.db, 'team', input.team, 'team') ?? null,
        input.min_severity,
        tx.nowUtc,
        tx.nowUtc,
      );
    const after = getConnector(rt, id);
    tx.audit({ entity_type: 'connector', entity_id: id, action: 'created', after });
    enqueueMissing(tx);
    return after;
  });
}

export function updateConnector(
  rt: Runtime,
  id: string,
  patch: z.output<typeof S.ConnectorPatchFields>,
  revision?: number,
): ConnectorDto {
  return withRegistryMutation(rt, (tx) => {
    const before = getConnector(rt, id);
    bumpRevision(tx, 'connectors', id, revision);
    assertNameFree(rt, patch.name, id);
    const team = resolveOptionalRef(tx.db, 'team', patch.team, 'team');
    tx.db
      .prepare(
        `UPDATE connectors SET name = ?, enabled = ?, secret_env = ?, target = ?, team_id = ?,
           min_severity = ? WHERE id = ?`,
      )
      .run(
        patch.name ?? before.name,
        (patch.enabled ?? before.enabled) ? 1 : 0,
        patch.secret_env ?? before.secret_env,
        patch.target === undefined ? before.target : patch.target,
        team === undefined ? (before.team?.id ?? null) : team,
        patch.min_severity ?? before.min_severity,
        id,
      );
    const after = getConnector(rt, id);
    tx.audit({ entity_type: 'connector', entity_id: id, action: 'updated', before, after });
    enqueueMissing(tx);
    return after;
  });
}

/** Queues a test message; the caller sends it at once. */
export function createTestDelivery(rt: Runtime, id: string, wanted: string | undefined): string {
  return withRegistryMutation(rt, (tx) => {
    const connector = tx.db.prepare('SELECT * FROM connectors WHERE id = ?').get(id) as
      | ConnectorRow
      | undefined;
    if (!connector) throw new AppError(404, 'not_found', 'No such connector');
    if (!connector.enabled) {
      throw new AppError(
        409,
        'connector_disabled',
        'Enable the connector first: nothing leaves without it',
      );
    }
    const channels = tx.db
      .prepare(
        `SELECT slack_channel_id AS channel FROM teams WHERE status = 'active'
            AND slack_channel_id IS NOT NULL AND (? IS NULL OR id = ?) ORDER BY name`,
      )
      .all(connector.team_id, connector.team_id) as { channel: string }[];
    const target =
      wanted ?? connector.target ?? channelFor(connector, channels[0]?.channel ?? null);
    if (!target) {
      throw new AppError(422, 'no_target', 'Give a channel to the connector or to a team first', {
        target: ['no_target'],
      });
    }
    return insertDelivery(tx, {
      dedupe_key: `test:${randomUUID()}`,
      kind: 'test',
      alert_id: null,
      connector_id: id,
      target,
    }) as string;
  });
}

// --- Deliveries ------------------------------------------------------------------

type DeliveryRow = Omit<DeliveryDto, 'connector' | 'credential'> & {
  connector_id: string;
  connector_name: string;
  credential_id: string | null;
  credential_name: string | null;
};

const DELIVERY_SELECT = `SELECT d.id, d.kind, d.state, d.target, d.connector_id, x.name AS connector_name,
    d.alert_id, c.id AS credential_id, c.name AS credential_name, d.message_id, d.attempts,
    d.next_attempt_at, d.last_error_code, d.sent_at, d.created_at
  FROM deliveries d JOIN connectors x ON x.id = d.connector_id
  LEFT JOIN alerts al ON al.id = d.alert_id
  LEFT JOIN credential_versions v ON v.id = al.version_id
  LEFT JOIN credentials c ON c.id = v.credential_id`;

function toDelivery(row: DeliveryRow): DeliveryDto {
  const { connector_id, connector_name, credential_id, credential_name, ...rest } = row;
  return {
    ...rest,
    connector: { id: connector_id, name: connector_name },
    credential: credential_id ? { id: credential_id, name: String(credential_name) } : null,
  };
}

export function getDelivery(rt: Runtime, id: string): DeliveryDto {
  const row = rt.db.db.prepare(`${DELIVERY_SELECT} WHERE d.id = ?`).get(id) as
    | DeliveryRow
    | undefined;
  if (!row) throw new AppError(404, 'not_found', 'No such delivery');
  return toDelivery(row);
}

export function listDeliveries(
  rt: Runtime,
  query: { page: number; page_size: number; state?: string | undefined },
): Page<DeliveryDto> {
  const state = query.state ?? null;
  const total = (
    rt.db.db
      .prepare('SELECT COUNT(*) AS n FROM deliveries WHERE (@state IS NULL OR state = @state)')
      .get({ state }) as { n: number }
  ).n;
  const rows = rt.db.db
    .prepare(
      `${DELIVERY_SELECT} WHERE (@state IS NULL OR d.state = @state)
        ORDER BY d.created_at DESC, d.rowid DESC LIMIT @limit OFFSET @offset`,
    )
    .all({
      state,
      limit: query.page_size,
      offset: (query.page - 1) * query.page_size,
    }) as DeliveryRow[];
  return { items: rows.map(toDelivery), page: query.page, page_size: query.page_size, total };
}

export function countDead(rt: Runtime): number {
  return (
    rt.db.db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE state = 'dead'").get() as {
      n: number;
    }
  ).n;
}

export function retryDelivery(rt: Runtime, id: string): DeliveryDto {
  return withRegistryMutation(rt, (tx) => {
    const before = getDelivery(rt, id);
    if (before.state !== 'dead') {
      throw new AppError(409, 'delivery_not_dead', 'Only a failed message can be sent again');
    }
    tx.db
      .prepare(
        "UPDATE deliveries SET state = 'pending', attempts = 0, next_attempt_at = ?, created_at = ? WHERE id = ?",
      )
      .run(tx.nowUtc, tx.nowUtc, id);
    tx.audit({
      entity_type: 'delivery',
      entity_id: id,
      credential_id: before.credential?.id ?? null,
      action: 'retried',
      before: { state: 'dead', last_error_code: before.last_error_code },
      after: { state: 'pending' },
    });
    rt.wakeOutbox();
    return getDelivery(rt, id);
  });
}
