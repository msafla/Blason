import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type * as S from '../../shared/schemas';
import type { AlertSettingsDto, Page, PolicyDto, Threshold } from '../../shared/schemas';
import { bumpRevision, withRegistryMutation } from '../db/database';
import { previewPolicy } from '../engine/alerts';
import { AppError } from '../http/errors';
import type { Runtime } from '../runtime';

type PolicyRow = {
  id: string;
  name: string;
  thresholds_json: string;
  repeat_expired_days: number;
  is_default: number;
  revision: number;
  created_at: string;
  updated_at: string;
  credentials: number;
};

const SELECT = `SELECT p.*, (SELECT COUNT(*) FROM credentials c WHERE c.status = 'active'
    AND (c.alert_policy_id = p.id OR (p.is_default = 1 AND c.alert_policy_id IS NULL))) AS credentials
  FROM alert_policies p`;

function toDto(row: PolicyRow): PolicyDto {
  return {
    id: row.id,
    name: row.name,
    thresholds: JSON.parse(row.thresholds_json) as Threshold[],
    repeat_expired_days: row.repeat_expired_days,
    is_default: row.is_default === 1,
    credentials: row.credentials,
    revision: row.revision,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

const sorted = (thresholds: Threshold[]): string =>
  JSON.stringify([...thresholds].sort((a, b) => b.days - a.days));

export function getPolicy(rt: Runtime, id: string): PolicyDto {
  const row = rt.db.db.prepare(`${SELECT} WHERE p.id = ?`).get(id) as PolicyRow | undefined;
  if (!row) throw new AppError(404, 'not_found', 'No such alert policy');
  return toDto(row);
}

export function listPolicies(rt: Runtime, page: number, pageSize: number): Page<PolicyDto> {
  const total = (
    rt.db.db.prepare('SELECT COUNT(*) AS n FROM alert_policies').get() as { n: number }
  ).n;
  const rows = rt.db.db
    .prepare(`${SELECT} ORDER BY p.is_default DESC, p.name LIMIT ? OFFSET ?`)
    .all(pageSize, (page - 1) * pageSize) as PolicyRow[];
  return { items: rows.map(toDto), page, page_size: pageSize, total };
}

function assertNameFree(rt: Runtime, name: string | undefined, exceptId: string | null): void {
  if (name === undefined) return;
  if (
    rt.db.db
      .prepare('SELECT 1 FROM alert_policies WHERE name = ? AND id IS NOT ?')
      .get(name, exceptId)
  ) {
    throw new AppError(409, 'name_taken', 'A policy already has this name', {
      name: ['name_taken'],
    });
  }
}

export function createPolicy(rt: Runtime, input: z.output<typeof S.PolicyCreateSchema>): PolicyDto {
  return withRegistryMutation(rt, (tx) => {
    assertNameFree(rt, input.name, null);
    const id = randomUUID();
    if (input.is_default) tx.db.prepare('UPDATE alert_policies SET is_default = 0').run();
    tx.db
      .prepare(
        `INSERT INTO alert_policies
           (id, name, thresholds_json, repeat_expired_days, is_default, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        sorted(input.thresholds),
        input.repeat_expired_days,
        input.is_default ? 1 : 0,
        tx.nowUtc,
        tx.nowUtc,
      );
    const after = getPolicy(rt, id);
    tx.audit({ entity_type: 'alert_policy', entity_id: id, action: 'created', after });
    return after;
  });
}

/** Thresholds apply at the next daily run; nothing is raised here. */
export function updatePolicy(
  rt: Runtime,
  id: string,
  patch: z.output<typeof S.PolicyPatchFields>,
  revision?: number,
): PolicyDto {
  return withRegistryMutation(rt, (tx) => {
    const before = getPolicy(rt, id);
    bumpRevision(tx, 'alert_policies', id, revision);
    assertNameFree(rt, patch.name, id);
    if (patch.is_default && !before.is_default) {
      tx.db.prepare('UPDATE alert_policies SET is_default = 0 WHERE is_default = 1').run();
    }
    tx.db
      .prepare(
        `UPDATE alert_policies SET name = ?, thresholds_json = ?, repeat_expired_days = ?, is_default = ?
          WHERE id = ?`,
      )
      .run(
        patch.name ?? before.name,
        sorted(patch.thresholds ?? before.thresholds),
        patch.repeat_expired_days ?? before.repeat_expired_days,
        patch.is_default || before.is_default ? 1 : 0,
        id,
      );
    const after = getPolicy(rt, id);
    tx.audit({ entity_type: 'alert_policy', entity_id: id, action: 'updated', before, after });
    return after;
  });
}

export function simulatePolicy(
  rt: Runtime,
  id: string,
  change: z.output<typeof S.PolicyPreviewSchema>,
): z.output<typeof S.PolicyPreviewDtoSchema> {
  const policy = getPolicy(rt, id);
  return previewPolicy(rt, {
    ...policy,
    thresholds: change.thresholds ?? policy.thresholds,
    repeat_expired_days: change.repeat_expired_days ?? policy.repeat_expired_days,
  });
}

export function getAlertSettings(rt: Runtime): AlertSettingsDto {
  return rt.db.db
    .prepare(
      `SELECT s.alert_time, s.timezone, s.digest_weekday, s.revision, s.updated_at, t.last_tick_on
         FROM alert_settings s, scheduler_state t WHERE s.id = 1 AND t.id = 1`,
    )
    .get() as AlertSettingsDto;
}

export function updateAlertSettings(
  rt: Runtime,
  patch: z.output<typeof S.AlertSettingsFields>,
  revision?: number,
): AlertSettingsDto {
  return withRegistryMutation(rt, (tx) => {
    const before = getAlertSettings(rt);
    bumpRevision(tx, 'alert_settings', 1, revision);
    tx.db
      .prepare(
        'UPDATE alert_settings SET alert_time = ?, timezone = ?, digest_weekday = ? WHERE id = 1',
      )
      .run(
        patch.alert_time ?? before.alert_time,
        patch.timezone ?? before.timezone,
        patch.digest_weekday === undefined ? before.digest_weekday : patch.digest_weekday,
      );
    const after = getAlertSettings(rt);
    tx.audit({ entity_type: 'alert_settings', entity_id: '1', action: 'updated', before, after });
    return after;
  });
}
