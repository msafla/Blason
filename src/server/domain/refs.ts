import type Database from 'better-sqlite3';
import { AppError } from '../http/errors';

type RefKind = 'team' | 'project' | 'app' | 'person' | 'alert_policy';

const LOOKUP: Record<RefKind, { sql: string; label: string }> = {
  team: { sql: 'SELECT id, status FROM teams WHERE id = @ref OR slug = @ref', label: 'team' },
  project: {
    sql: 'SELECT id, status FROM projects WHERE id = @ref OR slug = @ref',
    label: 'project',
  },
  app: {
    sql: "SELECT id, 'active' AS status FROM apps WHERE id = @ref OR slug = @ref",
    label: 'app',
  },
  person: {
    sql: 'SELECT id, status FROM people WHERE id = @ref OR email = lower(@ref)',
    label: 'person',
  },
  alert_policy: {
    sql: "SELECT id, 'active' AS status FROM alert_policies WHERE id = @ref OR name = @ref",
    label: 'alert policy',
  },
};

/** Identifier of an object named by its identifier or short name. */
export function resolveRef(
  db: Database.Database,
  kind: RefKind,
  ref: string,
  field: string = kind,
): string {
  const { sql, label } = LOOKUP[kind];
  const row = db.prepare(sql).get({ ref }) as { id: string; status: string } | undefined;
  if (row?.status === 'active') return row.id;
  const reason = row ? `${label}_${row.status}` : `unknown_${label.replace(' ', '_')}`;
  throw new AppError(
    422,
    'unknown_reference',
    row
      ? `The ${label} in "${field}" is ${row.status}: choose an active one`
      : `No ${label} has the identifier or short name given in "${field}": list them, or create it first`,
    { [field]: [reason] },
  );
}

/** Same, for an optional reference: `undefined` keeps, `null` clears. */
export function resolveOptionalRef(
  db: Database.Database,
  kind: RefKind,
  ref: string | null | undefined,
  field: string,
): string | null | undefined {
  return ref === undefined || ref === null ? ref : resolveRef(db, kind, ref, field);
}
