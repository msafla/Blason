import { readFileSync } from 'node:fs';
import type BetterSqlite3 from 'better-sqlite3';

const MIGRATIONS: { version: number; file: string }[] = [
  { version: 1, file: '001_initial.sql' },
  { version: 2, file: '002_assistant_approval.sql' },
];

/** The only place that knows the schema version; /health reads it from here. */
export const CURRENT_SCHEMA_VERSION = MIGRATIONS.at(-1)?.version ?? 0;

function readMigration(file: string): string {
  return readFileSync(new URL(`./migrations/${file}`, import.meta.url), 'utf8');
}

export function migrate(db: BetterSqlite3.Database): number {
  let version = db.pragma('user_version', { simple: true }) as number;
  // An older BLASON must not write to a database it does not understand.
  if (version > CURRENT_SCHEMA_VERSION) {
    throw new Error(
      `The database has schema ${version}, newer than this version of BLASON (${CURRENT_SCHEMA_VERSION})`,
    );
  }
  for (const migration of MIGRATIONS) {
    if (version >= migration.version) continue;
    const sql = readMigration(migration.file);
    db.transaction(() => {
      db.exec(sql);
      db.pragma(`user_version = ${migration.version}`);
    })();
    version = migration.version;
  }
  return version;
}
