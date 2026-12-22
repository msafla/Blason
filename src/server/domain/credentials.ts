import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type {
  CREDENTIAL_SORTS,
  CredentialCreate,
  CredentialDto,
  CredentialFilter,
  CredentialPatch,
  CredentialStatus,
  Page,
  Permission,
  RotateInput,
  VersionDto,
} from '../../shared/schemas';
import { bumpRevision, fold, type Tx, withRegistryMutation } from '../db/database';
import { closeAlerts, credentialBrief, evaluateCredential } from '../engine/alerts';
import { AppError } from '../http/errors';
import type { Runtime } from '../runtime';
import { addDays, diffDays } from './civil-date';
import { resolveOptionalRef, resolveRef } from './refs';
import { type DueFields, insertVersion, updateVersionRow, validateVersion } from './versions';

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

const DUE = 'COALESCE(v.expires_on, v.review_on)';

/** The displayed status, computed at read time: a stopped computer cannot make it wrong. */
const STATUS = `CASE
  WHEN c.status <> 'active' THEN c.status
  WHEN v.id IS NULL THEN 'needs_version'
  WHEN ${DUE} < @today THEN 'expired'
  WHEN ${DUE} <= @in7 THEN 'critical'
  WHEN ${DUE} <= @in30 THEN 'expiring'
  WHEN v.expires_on IS NULL THEN 'no_expiry'
  ELSE 'valid' END`;

const UNOWNED = "(c.owner_id IS NULL OR o.status = 'left')";
const REVOKE_PENDING = `EXISTS (SELECT 1 FROM credential_versions s
  WHERE s.credential_id = c.id AND s.state = 'superseded')`;

const FROM = `FROM credentials c
  JOIN projects p ON p.id = c.project_id
  JOIN apps a ON a.id = c.app_id
  JOIN teams t ON t.id = c.team_id
  LEFT JOIN people o ON o.id = c.owner_id
  LEFT JOIN people b ON b.id = c.backup_owner_id
  LEFT JOIN credential_versions v ON v.credential_id = c.id AND v.state = 'current'`;

const COLUMNS = `c.*, ${STATUS} AS computed_status, ${DUE} AS due_on,
  ${UNOWNED} AS unowned, ${REVOKE_PENDING} AS revoke_pending,
  p.slug AS project_slug, p.name AS project_name,
  a.slug AS app_slug, a.label AS app_label, a.console_url AS app_console,
  t.slug AS team_slug, t.name AS team_name,
  o.display_name AS owner_name, o.email AS owner_email, o.status AS owner_status,
  b.display_name AS backup_name, b.email AS backup_email, b.status AS backup_status,
  v.id AS version_id`;

type Row = Record<string, string | number | null> & {
  id: string;
  status: 'active' | 'closed' | 'deleted';
  computed_status: CredentialStatus;
  due_on: string | null;
  version_id: string | null;
};

const dayParams = (today: string) => ({ today, in7: addDays(today, 7), in30: addDays(today, 30) });

const VERSION_COLUMNS = `id, version_no, state, issued_on, expires_on, review_on, no_expiry_reason,
  vault_url, key_hint, revoke_by, revoked_on, created_at, updated_at`;

function nextActions(row: Row): CredentialDto['next_actions'] {
  if (row.status === 'deleted') return ['restore'];
  if (row.status === 'closed') return ['restore', 'delete'];
  return row.version_id
    ? ['rotate', 'update_version', 'revoke_version', 'close', 'delete']
    : ['rotate', ...(row.revoke_pending ? (['revoke_version'] as const) : []), 'close', 'delete'];
}

function toDto(db: Database.Database, today: string, row: Row): CredentialDto {
  const person = (prefix: 'owner' | 'backup', id: string | number | null | undefined) =>
    id
      ? {
          id: String(id),
          display_name: String(row[`${prefix}_name`]),
          email: row[`${prefix}_email`] as string | null,
          status: row[`${prefix}_status`] as 'active' | 'left',
        }
      : null;
  return {
    id: row.id,
    name: String(row.name),
    status: row.computed_status,
    days_left: row.due_on ? diffDays(row.due_on, today) : null,
    due_on: row.due_on,
    revoke_pending: row.revoke_pending === 1,
    unowned: row.unowned === 1,
    project: {
      id: String(row.project_id),
      slug: String(row.project_slug),
      name: String(row.project_name),
    },
    app: {
      id: String(row.app_id),
      slug: String(row.app_slug),
      label: String(row.app_label),
      console_url: row.app_console as string | null,
    },
    team: { id: String(row.team_id), slug: String(row.team_slug), name: String(row.team_name) },
    owner: person('owner', row.owner_id),
    backup_owner: person('backup', row.backup_owner_id),
    kind: row.kind as CredentialDto['kind'],
    environment: row.environment as CredentialDto['environment'],
    usage_note: String(row.usage_note),
    alert_policy_id: row.alert_policy_id as string | null,
    permissions: db
      .prepare(
        'SELECT permission, level FROM credential_permissions WHERE credential_id = ? ORDER BY permission',
      )
      .all(row.id) as Permission[],
    current_version: row.version_id
      ? (db
          .prepare(`SELECT ${VERSION_COLUMNS} FROM credential_versions WHERE id = ?`)
          .get(row.version_id) as VersionDto)
      : null,
    next_actions: nextActions(row),
    revision: Number(row.revision),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export function getCredential(rt: Runtime, id: string): CredentialDto {
  const today = rt.today();
  const row = rt.db.db
    .prepare(`SELECT ${COLUMNS} ${FROM} WHERE c.id = @id`)
    .get({ id, ...dayParams(today) }) as Row | undefined;
  if (!row) throw new AppError(404, 'not_found', 'No such credential');
  return toDto(rt.db.db, today, row);
}

function buildFilter(filter: CredentialFilter, today: string) {
  const clauses: string[] = [];
  const params: Record<string, unknown> = dayParams(today);
  const add = (sql: string, name: string, value: unknown) => {
    if (value === undefined || value === '') return;
    clauses.push(sql);
    params[name] = value;
  };
  if (filter.status) add(`${STATUS} = @status`, 'status', filter.status);
  else clauses.push("c.status = 'active'");
  add('(p.id = @project OR p.slug = @project)', 'project', filter.project);
  add('(a.id = @app OR a.slug = @app)', 'app', filter.app);
  add('(t.id = @team OR t.slug = @team)', 'team', filter.team);
  add('(o.id = @owner OR o.email = lower(@owner))', 'owner', filter.owner);
  add('c.environment = @environment', 'environment', filter.environment);
  add(
    'EXISTS (SELECT 1 FROM credential_permissions x WHERE x.credential_id = c.id AND x.level = @level)',
    'level',
    filter.level,
  );
  add(`${DUE} <= @due_before`, 'due_before', filter.due_before);
  add(`${DUE} >= @due_after`, 'due_after', filter.due_after);
  add(
    `(instr(fold(c.name), @search) > 0 OR instr(fold(c.usage_note), @search) > 0
      OR instr(fold(p.name), @search) > 0 OR instr(fold(a.label), @search) > 0
      OR instr(fold(t.name), @search) > 0 OR instr(fold(COALESCE(o.display_name, '')), @search) > 0
      OR instr(lower(COALESCE(v.key_hint, '')), @search) > 0)`,
    'search',
    filter.search ? fold(filter.search) : undefined,
  );
  if (filter.unowned) clauses.push(`${UNOWNED} = ${filter.unowned === 'true' ? 1 : 0}`);
  if (filter.revoke_pending) {
    clauses.push(`${REVOKE_PENDING} = ${filter.revoke_pending === 'true' ? 1 : 0}`);
  }
  if (filter.no_expiry) {
    clauses.push(
      `v.id IS NOT NULL AND v.expires_on IS ${filter.no_expiry === 'true' ? '' : 'NOT'} NULL`,
    );
  }
  return { where: `WHERE ${clauses.join(' AND ')}`, params };
}

const ORDER: Record<(typeof CREDENTIAL_SORTS)[number], string> = {
  // An entry without a key in service has no date and comes first.
  due_on: `${DUE}`,
  '-due_on': `${DUE} DESC`,
  name: 'fold(c.name)',
  '-name': 'fold(c.name) DESC',
  '-updated_at': 'c.updated_at DESC',
};

export function listCredentials(
  rt: Runtime,
  filter: CredentialFilter,
  options: { page: number; page_size: number; sort?: (typeof CREDENTIAL_SORTS)[number] },
): Page<CredentialDto> {
  const { db } = rt.db;
  const today = rt.today();
  const { where, params } = buildFilter(filter, today);
  const total = (db.prepare(`SELECT COUNT(*) AS n ${FROM} ${where}`).get(params) as { n: number })
    .n;
  const rows = db
    .prepare(
      `SELECT ${COLUMNS} ${FROM} ${where}
        ORDER BY ${ORDER[options.sort ?? 'due_on']}, fold(c.name), c.id LIMIT @limit OFFSET @offset`,
    )
    .all({
      ...params,
      limit: options.page_size,
      offset: (options.page - 1) * options.page_size,
    }) as Row[];
  return {
    items: rows.map((row) => toDto(db, today, row)),
    page: options.page,
    page_size: options.page_size,
    total,
  };
}

/** Counters for the summary, grouped by a column of the shared query. */
export function countByStatus(
  rt: Runtime,
  group: 'team' | 'project' | null,
): { slug: string; name: string; status: CredentialStatus; n: number }[] {
  const alias = group === 'project' ? 'p' : 't';
  return rt.db.db
    .prepare(
      `SELECT ${group ? `${alias}.slug` : "''"} AS slug, ${group ? `${alias}.name` : "''"} AS name,
              ${STATUS} AS status, COUNT(*) AS n
         ${FROM} WHERE c.status = 'active' GROUP BY 1, 2, 3 ORDER BY 2`,
    )
    .all(dayParams(rt.today())) as {
    slug: string;
    name: string;
    status: CredentialStatus;
    n: number;
  }[];
}

export function countFlags(rt: Runtime): { unowned: number; revoke_pending: number } {
  return rt.db.db
    .prepare(
      `SELECT COALESCE(SUM(${UNOWNED}), 0) AS unowned, COALESCE(SUM(${REVOKE_PENDING}), 0) AS revoke_pending
         ${FROM} WHERE c.status = 'active'`,
    )
    .get() as { unowned: number; revoke_pending: number };
}

export function listVersions(
  rt: Runtime,
  id: string,
  page: number,
  pageSize: number,
): Page<VersionDto> {
  getCredential(rt, id);
  const total = (
    rt.db.db
      .prepare('SELECT COUNT(*) AS n FROM credential_versions WHERE credential_id = ?')
      .get(id) as {
      n: number;
    }
  ).n;
  const items = rt.db.db
    .prepare(
      `SELECT ${VERSION_COLUMNS} FROM credential_versions WHERE credential_id = ?
        ORDER BY version_no DESC LIMIT ? OFFSET ?`,
    )
    .all(id, pageSize, (page - 1) * pageSize) as VersionDto[];
  return { items, page, page_size: pageSize, total };
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

type Change = { before: CredentialDto | null; action: string };

function record(tx: Tx, id: string, change: Change): CredentialDto {
  const after = getCredential(tx.rt, id);
  tx.audit({
    entity_type: 'credential',
    entity_id: id,
    credential_id: id,
    action: change.action,
    before: change.before,
    after,
  });
  return after;
}

function announce(
  tx: Tx,
  type: Parameters<Tx['emit']>[0],
  id: string,
  extra: Record<string, unknown> = {},
): void {
  tx.emit(type, { credential: credentialBrief(tx.db, id), ...extra });
}

/** Reads an entry, checks its state, and takes the next revision before any change. */
function begin(tx: Tx, id: string, revision: number | undefined, states: string[]): CredentialDto {
  const before = getCredential(tx.rt, id);
  bumpRevision(tx, 'credentials', id, revision);
  const state =
    before.status === 'closed' || before.status === 'deleted' ? before.status : 'active';
  if (!states.includes(state)) {
    throw new AppError(
      409,
      `credential_${state}`,
      state === 'active'
        ? 'This entry is active: nothing to restore'
        : `This entry is ${state}: restore it first`,
    );
  }
  return before;
}

function assertNameFree(tx: Tx, id: string | null, key: Record<string, unknown>): void {
  const taken = tx.db
    .prepare(
      `SELECT 1 FROM credentials WHERE project_id = @project_id AND app_id = @app_id
          AND environment = @environment AND name = @name AND status <> 'deleted' AND id IS NOT @id`,
    )
    .get({ ...key, id });
  if (taken) {
    throw new AppError(
      409,
      'name_taken',
      'A key already has this name for this project, application and environment',
      { name: ['name_taken'] },
    );
  }
}

function assertDistinctPeople(owner: unknown, backup: unknown): void {
  if (owner && owner === backup) {
    throw new AppError(422, 'validation_error', 'The backup must be someone else', {
      backup_owner: ['same_as_owner'],
    });
  }
}

function replacePermissions(tx: Tx, id: string, permissions: Permission[]): void {
  tx.db.prepare('DELETE FROM credential_permissions WHERE credential_id = ?').run(id);
  const insert = tx.db.prepare(
    'INSERT INTO credential_permissions (credential_id, permission, level) VALUES (?, ?, ?)',
  );
  for (const { permission, level } of permissions) insert.run(id, permission, level);
}

export function createCredential(rt: Runtime, input: CredentialCreate): CredentialDto {
  return withRegistryMutation(rt, (tx) => {
    const { db } = tx;
    const version = validateVersion(input.version, tx.today);
    const row = {
      id: randomUUID(),
      name: input.name,
      project_id: resolveRef(db, 'project', input.project),
      app_id: resolveRef(db, 'app', input.app),
      team_id: resolveRef(db, 'team', input.team),
      owner_id: resolveOptionalRef(db, 'person', input.owner, 'owner') ?? null,
      backup_owner_id: resolveOptionalRef(db, 'person', input.backup_owner, 'backup_owner') ?? null,
      kind: input.kind,
      environment: input.environment,
      usage_note: input.usage_note ?? '',
      alert_policy_id:
        resolveOptionalRef(db, 'alert_policy', input.alert_policy, 'alert_policy') ?? null,
      now: tx.nowUtc,
    };
    assertDistinctPeople(row.owner_id, row.backup_owner_id);
    assertNameFree(tx, null, {
      project_id: row.project_id,
      app_id: row.app_id,
      environment: row.environment,
      name: row.name,
    });
    db.prepare(
      `INSERT INTO credentials (id, name, project_id, app_id, team_id, owner_id, backup_owner_id, kind,
         environment, usage_note, alert_policy_id, created_at, updated_at)
       VALUES (@id, @name, @project_id, @app_id, @team_id, @owner_id, @backup_owner_id, @kind,
         @environment, @usage_note, @alert_policy_id, @now, @now)`,
    ).run(row);
    replacePermissions(tx, row.id, input.permissions);
    insertVersion(tx, row.id, 1, version);
    announce(tx, 'credential.created', row.id);
    evaluateCredential(tx, row.id);
    return record(tx, row.id, { before: null, action: 'created' });
  });
}

export function updateCredential(
  rt: Runtime,
  id: string,
  patch: CredentialPatch,
  revision?: number,
): CredentialDto {
  return withRegistryMutation(rt, (tx) => {
    const { db } = tx;
    const before = begin(tx, id, revision, ['active']);
    const pick = <T>(value: T | undefined, current: T): T =>
      value === undefined ? current : value;
    const row = {
      id,
      name: patch.name ?? before.name,
      project_id: patch.project ? resolveRef(db, 'project', patch.project) : before.project.id,
      app_id: patch.app ? resolveRef(db, 'app', patch.app) : before.app.id,
      team_id: patch.team ? resolveRef(db, 'team', patch.team) : before.team.id,
      owner_id: pick(
        resolveOptionalRef(db, 'person', patch.owner, 'owner'),
        before.owner?.id ?? null,
      ),
      backup_owner_id: pick(
        resolveOptionalRef(db, 'person', patch.backup_owner, 'backup_owner'),
        before.backup_owner?.id ?? null,
      ),
      kind: patch.kind ?? before.kind,
      environment: patch.environment ?? before.environment,
      usage_note: patch.usage_note ?? before.usage_note,
      alert_policy_id: pick(
        resolveOptionalRef(db, 'alert_policy', patch.alert_policy, 'alert_policy'),
        before.alert_policy_id,
      ),
    };
    assertDistinctPeople(row.owner_id, row.backup_owner_id);
    assertNameFree(tx, id, {
      project_id: row.project_id,
      app_id: row.app_id,
      environment: row.environment,
      name: row.name,
    });
    db.prepare(
      `UPDATE credentials SET name = @name, project_id = @project_id, app_id = @app_id,
         team_id = @team_id, owner_id = @owner_id, backup_owner_id = @backup_owner_id, kind = @kind,
         environment = @environment, usage_note = @usage_note, alert_policy_id = @alert_policy_id
       WHERE id = @id`,
    ).run(row);
    announce(tx, 'credential.updated', id);
    if (row.alert_policy_id !== before.alert_policy_id) evaluateCredential(tx, id);
    return record(tx, id, { before, action: 'updated' });
  });
}

export function setPermissions(
  rt: Runtime,
  id: string,
  permissions: Permission[],
  revision?: number,
): CredentialDto {
  return withRegistryMutation(rt, (tx) => {
    const before = begin(tx, id, revision, ['active']);
    replacePermissions(tx, id, permissions);
    announce(tx, 'credential.updated', id);
    return record(tx, id, { before, action: 'permissions_replaced' });
  });
}

type VersionRow = DueFields & {
  id: string;
  version_no: number;
  state: 'current' | 'superseded' | 'revoked';
  issued_on: string;
  revoked_on: string | null;
  vault_url: string | null;
  key_hint: string | null;
};

function versionRow(tx: Tx, credentialId: string, no: number): VersionRow {
  const row = tx.db
    .prepare('SELECT * FROM credential_versions WHERE credential_id = ? AND version_no = ?')
    .get(credentialId, no) as VersionRow | undefined;
  if (!row) throw new AppError(404, 'not_found', 'No such version');
  return row;
}

export function updateVersion(
  rt: Runtime,
  id: string,
  no: number,
  patch: Parameters<typeof updateVersionRow>[2],
  revision?: number,
): CredentialDto {
  return withRegistryMutation(rt, (tx) => {
    const before = begin(tx, id, revision, ['active']);
    const row = versionRow(tx, id, no);
    if (updateVersionRow(tx, row, patch)) evaluateCredential(tx, id);
    announce(tx, 'credential.updated', id, { version_no: no });
    return record(tx, id, { before, action: 'version_updated' });
  });
}

function revokeRow(tx: Tx, row: VersionRow, revokedOn: string): void {
  if (revokedOn < row.issued_on || revokedOn > tx.today) {
    throw new AppError(
      422,
      'validation_error',
      `The revocation date must be between ${row.issued_on} and ${tx.today}`,
      { revoked_on: [revokedOn > tx.today ? 'date_in_future' : 'before_issued_on'] },
    );
  }
  tx.db
    .prepare(
      `UPDATE credential_versions SET state = 'revoked', revoked_on = ?, revoke_by = NULL, updated_at = ?
        WHERE id = ?`,
    )
    .run(revokedOn, tx.nowUtc, row.id);
  closeAlerts(tx, row.id);
}

export function rotateCredential(
  rt: Runtime,
  id: string,
  input: RotateInput,
  revision?: number,
): CredentialDto {
  return withRegistryMutation(rt, (tx) => {
    const before = begin(tx, id, revision, ['active']);
    const version = validateVersion(input.version, tx.today);
    const { current_version: current } = before;
    if (current && !input.previous) {
      throw new AppError(422, 'validation_error', 'Say what happens to the previous key', {
        previous: ['required_when_a_key_is_in_service'],
      });
    }
    if (current && input.previous) {
      const row = versionRow(tx, id, current.version_no);
      if (input.previous.action === 'revoked') {
        revokeRow(tx, row, input.previous.revoked_on);
      } else {
        if (input.previous.revoke_by < tx.today) {
          throw new AppError(422, 'validation_error', 'The revocation deadline is in the past', {
            'previous.revoke_by': ['date_in_past'],
          });
        }
        tx.db
          .prepare(
            `UPDATE credential_versions SET state = 'superseded', revoke_by = ?, due_set_on = ?,
               alert_episode = ?, updated_at = ? WHERE id = ?`,
          )
          .run(input.previous.revoke_by, tx.today, randomUUID(), tx.nowUtc, row.id);
        closeAlerts(tx, row.id);
      }
    }
    const { last } = tx.db
      .prepare('SELECT MAX(version_no) AS last FROM credential_versions WHERE credential_id = ?')
      .get(id) as { last: number };
    insertVersion(tx, id, last + 1, {
      ...version,
      // The new key usually lives at the same place in the vault.
      vault_url:
        input.version.vault_url === undefined ? (current?.vault_url ?? null) : version.vault_url,
    });
    announce(tx, 'credential.rotated', id, { version_no: last + 1 });
    evaluateCredential(tx, id);
    return record(tx, id, { before, action: 'rotated' });
  });
}

export function revokeVersion(
  rt: Runtime,
  id: string,
  no: number,
  revokedOn: string,
  revision?: number,
): CredentialDto {
  return withRegistryMutation(rt, (tx) => {
    const before = begin(tx, id, revision, ['active']);
    const row = versionRow(tx, id, no);
    if (row.state === 'revoked') {
      throw new AppError(409, 'version_revoked', 'This version is already revoked');
    }
    revokeRow(tx, row, revokedOn);
    announce(tx, 'credential.revoked', id, { version_no: no, revoked_on: revokedOn });
    return record(tx, id, { before, action: 'version_revoked' });
  });
}

function liveVersions(tx: Tx, id: string): VersionRow[] {
  return tx.db
    .prepare("SELECT * FROM credential_versions WHERE credential_id = ? AND state <> 'revoked'")
    .all(id) as VersionRow[];
}

export function closeCredential(
  rt: Runtime,
  id: string,
  revokedOn: string | undefined,
  revision?: number,
): CredentialDto {
  return withRegistryMutation(rt, (tx) => {
    const before = begin(tx, id, revision, ['active']);
    const live = liveVersions(tx, id);
    if (live.length > 0 && !revokedOn) {
      throw new AppError(
        409,
        'version_not_revoked',
        'A version still works at its issuer: revoke it there, then send revoked_on',
        { revoked_on: ['version_not_revoked'] },
      );
    }
    for (const row of live) {
      revokeRow(tx, row, revokedOn as string);
      announce(tx, 'credential.revoked', id, { version_no: row.version_no, revoked_on: revokedOn });
    }
    tx.db.prepare("UPDATE credentials SET status = 'closed' WHERE id = ?").run(id);
    announce(tx, 'credential.closed', id);
    return record(tx, id, { before, action: 'closed' });
  });
}

export function deleteCredential(rt: Runtime, id: string, revision?: number): CredentialDto {
  return withRegistryMutation(rt, (tx) => {
    const before = begin(tx, id, revision, ['active', 'closed']);
    tx.db.prepare("UPDATE credentials SET status = 'deleted' WHERE id = ?").run(id);
    for (const row of liveVersions(tx, id)) closeAlerts(tx, row.id);
    announce(tx, 'credential.updated', id, { status: 'deleted' });
    return record(tx, id, { before, action: 'deleted' });
  });
}

export function restoreCredential(
  rt: Runtime,
  id: string,
  newName: string | undefined,
  revision?: number,
): CredentialDto {
  return withRegistryMutation(rt, (tx) => {
    const before = begin(tx, id, revision, ['closed', 'deleted']);
    const name = newName ?? before.name;
    assertNameFree(tx, id, {
      project_id: before.project.id,
      app_id: before.app.id,
      environment: before.environment,
      name,
    });
    tx.db.prepare("UPDATE credentials SET status = 'active', name = ? WHERE id = ?").run(name, id);
    // A new episode lets the threshold already reached be raised again, once.
    for (const row of liveVersions(tx, id)) {
      tx.db
        .prepare('UPDATE credential_versions SET alert_episode = ?, updated_at = ? WHERE id = ?')
        .run(randomUUID(), tx.nowUtc, row.id);
    }
    announce(tx, 'credential.updated', id, { status: 'active' });
    evaluateCredential(tx, id);
    return record(tx, id, { before, action: 'restored' });
  });
}
