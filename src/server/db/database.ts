import { chmodSync, closeSync, openSync } from 'node:fs';
import Database from 'better-sqlite3';
import type { CivilDate, EventType } from '../../shared/schemas';
import { currentSource } from '../context';
import { AppError } from '../http/errors';
import type { Runtime } from '../runtime';
import { type AuditEvent, type AuditSource, insertAudit } from './audit';
import { insertEvent } from './events';
import { migrate } from './migrate';

export type DatabaseHandle = {
  db: Database.Database;
  path: string;
  schemaVersion: number;
  close(): void;
};

/** Lower case without accents, so a search for `deploiement` finds `Déploiement`. */
export function fold(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Creates the file with owner-only rights; SQLite gives its sidecars the same mode. */
export function ensurePrivateFile(path: string): void {
  closeSync(openSync(path, 'a', 0o600));
  chmodSync(path, 0o600);
}

export function openDatabase(path: string): DatabaseHandle {
  if (path !== ':memory:') ensurePrivateFile(path);
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.function('fold', { deterministic: true }, (value) =>
    typeof value === 'string' ? fold(value) : '',
  );
  const schemaVersion = migrate(db);
  return { db, path, schemaVersion, close: () => db.close() };
}

export type Tx = {
  db: Database.Database;
  rt: Runtime;
  source: AuditSource;
  nowUtc: string;
  today: CivilDate;
  audit(event: AuditEvent): void;
  emit(type: EventType, data: Record<string, unknown>): void;
};

/**
 * One synchronous, indivisible change of the registry: rows, audit, events,
 * alerts and outbox commit together. Nested calls become savepoints, which is
 * how an AI batch runs several operations as one.
 */
export function withRegistryMutation<T>(rt: Runtime, fn: (tx: Tx) => T): T {
  const { db } = rt.db;
  const nowUtc = rt.clock.nowUtc();
  const source = currentSource();
  const tx: Tx = {
    db,
    rt,
    source,
    nowUtc,
    today: rt.today(),
    audit: (event) => insertAudit(db, event, source, nowUtc),
    emit: (type, data) => insertEvent(db, type, data, nowUtc),
  };
  return db.transaction(() => fn(tx))();
}

export type RevisionedTable =
  | 'teams'
  | 'people'
  | 'projects'
  | 'apps'
  | 'alert_policies'
  | 'credentials'
  | 'connectors'
  | 'alert_settings';

/**
 * Moves an object to its next revision. With `expected`, the change is refused
 * when someone else modified the object since the caller read it.
 */
export function bumpRevision(
  tx: Tx,
  table: RevisionedTable,
  id: string | number,
  expected: number | undefined,
): void {
  const changed = tx.db
    .prepare(
      `UPDATE ${table} SET revision = revision + 1, updated_at = @now
        WHERE id = @id AND (@expected IS NULL OR revision = @expected)`,
    )
    .run({ id, now: tx.nowUtc, expected: expected ?? null }).changes;
  if (changed === 0) {
    throw new AppError(409, 'revision_conflict', 'Changed since you read it: read it again', {
      revision: ['revision_conflict'],
    });
  }
}
