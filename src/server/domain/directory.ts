import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type * as S from '../../shared/schemas';
import type { AppDto, Page, PersonDto, ProjectDto, TeamDto } from '../../shared/schemas';
import { bumpRevision, fold, type Tx, withRegistryMutation } from '../db/database';
import { enqueueMissing } from '../engine/alerts';
import { AppError } from '../http/errors';
import type { Runtime } from '../runtime';
import { resolveRef } from './refs';

type Create = {
  teams: z.output<typeof S.TeamCreateSchema>;
  people: z.output<typeof S.PersonCreateSchema>;
  projects: z.output<typeof S.ProjectCreateSchema>;
  apps: z.output<typeof S.AppCreateSchema>;
};
type Patch = {
  teams: z.output<typeof S.TeamPatchFields>;
  people: z.output<typeof S.PersonPatchFields>;
  projects: z.output<typeof S.ProjectPatchFields>;
  apps: z.output<typeof S.AppPatchFields>;
};
type Dto = { teams: TeamDto; people: PersonDto; projects: ProjectDto; apps: AppDto };
export type DirectoryKind = keyof Dto;
export const DIRECTORY_KINDS: DirectoryKind[] = ['teams', 'people', 'projects', 'apps'];

type Spec = {
  entity: string;
  /** Unique short name, and the error code when it is taken. */
  key: 'slug' | 'email';
  label: 'name' | 'display_name' | 'label';
  columns: readonly string[];
  /** How active keys point at a row of this table. */
  usedBy: string;
  hasTeam: boolean;
};

const SPECS: Record<DirectoryKind, Spec> = {
  teams: {
    entity: 'team',
    key: 'slug',
    label: 'name',
    columns: ['slug', 'name', 'slack_channel_id', 'status'],
    usedBy: 'c.team_id = x.id',
    hasTeam: false,
  },
  people: {
    entity: 'person',
    key: 'email',
    label: 'display_name',
    columns: ['display_name', 'email', 'slack_user_id', 'status'],
    usedBy: '(c.owner_id = x.id OR c.backup_owner_id = x.id)',
    hasTeam: true,
  },
  projects: {
    entity: 'project',
    key: 'slug',
    label: 'name',
    columns: ['slug', 'name', 'description', 'status'],
    usedBy: 'c.project_id = x.id',
    hasTeam: true,
  },
  apps: {
    entity: 'app',
    key: 'slug',
    label: 'label',
    columns: ['slug', 'label', 'console_url', 'default_lifetime_days'],
    usedBy: 'c.app_id = x.id',
    hasTeam: false,
  },
};

type Row = Record<string, unknown> & { id: string };

function select(kind: DirectoryKind, where: string, tail = ''): string {
  const spec = SPECS[kind];
  return `SELECT x.*, ${spec.hasTeam ? 't.slug AS team_slug, t.name AS team_name,' : ''}
      (SELECT COUNT(*) FROM credentials c WHERE c.status = 'active' AND ${spec.usedBy}) AS credentials
    FROM ${kind} x ${spec.hasTeam ? 'JOIN teams t ON t.id = x.team_id' : ''} ${where} ${tail}`;
}

function toDto<K extends DirectoryKind>(kind: K, row: Row): Dto[K] {
  const spec = SPECS[kind];
  const dto: Record<string, unknown> = { id: row.id };
  for (const column of spec.columns) dto[column] = row[column];
  if (spec.hasTeam) {
    dto.team = { id: row.team_id, slug: row.team_slug, name: row.team_name };
  }
  dto.credentials = row.credentials;
  dto.revision = row.revision;
  dto.created_at = row.created_at;
  dto.updated_at = row.updated_at;
  return dto as Dto[K];
}

export function getEntry<K extends DirectoryKind>(rt: Runtime, kind: K, id: string): Dto[K] {
  const row = rt.db.db.prepare(select(kind, 'WHERE x.id = ?')).get(id) as Row | undefined;
  if (!row) throw new AppError(404, 'not_found', `No such ${SPECS[kind].entity}`);
  return toDto(kind, row);
}

export function listEntries<K extends DirectoryKind>(
  rt: Runtime,
  kind: K,
  query: { page: number; page_size: number; search?: string | undefined },
): Page<Dto[K]> {
  const { db } = rt.db;
  const spec = SPECS[kind];
  const where = query.search
    ? `WHERE instr(fold(x.${spec.label}), @search) > 0 OR instr(fold(COALESCE(x.${spec.key}, '')), @search) > 0`
    : '';
  const params = query.search ? { search: fold(query.search) } : {};
  const total = (
    db.prepare(`SELECT COUNT(*) AS n FROM ${kind} x ${where}`).get(params) as { n: number }
  ).n;
  const active = kind === 'apps' ? '' : "x.status <> 'active',";
  const rows = db
    .prepare(
      select(
        kind,
        where,
        `ORDER BY ${active} fold(x.${spec.label}), x.id LIMIT @limit OFFSET @offset`,
      ),
    )
    .all({
      ...params,
      limit: query.page_size,
      offset: (query.page - 1) * query.page_size,
    }) as Row[];
  return {
    items: rows.map((row) => toDto(kind, row)),
    page: query.page,
    page_size: query.page_size,
    total,
  };
}

function assertKeyFree(tx: Tx, kind: DirectoryKind, value: unknown, exceptId: string | null): void {
  if (value === undefined || value === null) return;
  const { key } = SPECS[kind];
  const taken = tx.db
    .prepare(`SELECT 1 FROM ${kind} WHERE ${key} = ? AND id IS NOT ?`)
    .get(value, exceptId);
  if (taken) {
    throw new AppError(409, `${key}_taken`, `This ${key} already exists`, {
      [key]: [`${key}_taken`],
    });
  }
}

export function createEntry<K extends DirectoryKind>(
  rt: Runtime,
  kind: K,
  input: Create[K],
): Dto[K] {
  const spec = SPECS[kind];
  return withRegistryMutation(rt, (tx) => {
    const values = input as Record<string, unknown>;
    assertKeyFree(tx, kind, values[spec.key], null);
    const row: Record<string, unknown> = {
      id: randomUUID(),
      created_at: tx.nowUtc,
      updated_at: tx.nowUtc,
    };
    for (const column of spec.columns) {
      if (values[column] !== undefined) row[column] = values[column];
    }
    if (spec.hasTeam) row.team_id = resolveRef(tx.db, 'team', String(values.team));
    const names = Object.keys(row);
    tx.db
      .prepare(
        `INSERT INTO ${kind} (${names.join(', ')}) VALUES (${names.map((n) => `@${n}`).join(', ')})`,
      )
      .run(row);
    const dto = getEntry(rt, kind, String(row.id));
    tx.audit({ entity_type: spec.entity, entity_id: dto.id, action: 'created', after: dto });
    return dto;
  });
}

export function updateEntry<K extends DirectoryKind>(
  rt: Runtime,
  kind: K,
  id: string,
  patch: Patch[K],
  revision?: number,
): Dto[K] {
  const spec = SPECS[kind];
  return withRegistryMutation(rt, (tx) => {
    const before = getEntry(rt, kind, id);
    bumpRevision(tx, kind, id, revision);
    const values = patch as Record<string, unknown>;
    assertKeyFree(tx, kind, values[spec.key], id);
    if (values.status === 'archived' && before.credentials > 0) {
      throw new AppError(
        409,
        'in_use',
        'Active keys still belong to it: move or close them first',
        {
          status: ['in_use'],
        },
      );
    }
    const row: Record<string, unknown> = {};
    for (const column of spec.columns) {
      if (values[column] !== undefined) row[column] = values[column];
    }
    if (values.team !== undefined) row.team_id = resolveRef(tx.db, 'team', String(values.team));
    const names = Object.keys(row);
    if (names.length > 0) {
      tx.db
        .prepare(
          `UPDATE ${kind} SET ${names.map((name) => `${name} = @${name}`).join(', ')} WHERE id = @id`,
        )
        .run({ ...row, id });
    }
    const after = getEntry(rt, kind, id);
    tx.audit({
      entity_type: spec.entity,
      entity_id: id,
      action: values.status === 'archived' ? 'archived' : 'updated',
      before,
      after,
    });
    // A channel or a Slack identifier that arrives late still gets the open alerts.
    if ('slack_channel_id' in row || 'slack_user_id' in row) enqueueMissing(tx);
    return after;
  });
}
