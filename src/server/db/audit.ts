import { randomUUID } from 'node:crypto';
import type BetterSqlite3 from 'better-sqlite3';
import type { AuditDto, Page } from '../../shared/schemas';
import { currentActor } from '../context';

export type AuditSource = 'api' | 'mcp' | 'import' | 'system';

export type AuditEvent = {
  entity_type: string;
  entity_id: string;
  credential_id?: string | null;
  action: string;
  before?: unknown;
  after?: unknown;
};

const json = (value: unknown): string | null =>
  value === undefined || value === null ? null : JSON.stringify(value);

export function insertAudit(
  db: BetterSqlite3.Database,
  event: AuditEvent,
  source: AuditSource,
  atUtc: string,
): void {
  db.prepare(
    `INSERT INTO audit_events
       (id, entity_type, entity_id, credential_id, action, before_json, after_json, source, actor, at_utc)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    event.entity_type,
    event.entity_id,
    event.credential_id ?? null,
    event.action,
    json(event.before),
    json(event.after),
    source,
    currentActor(source),
    atUtc,
  );
}

type AuditRow = Omit<AuditDto, 'before' | 'after'> & {
  before_json: string | null;
  after_json: string | null;
};

export function listAuditEvents(
  db: BetterSqlite3.Database,
  credentialId: string,
  page: number,
  pageSize: number,
): Page<AuditDto> {
  const total = (
    db
      .prepare('SELECT COUNT(*) AS n FROM audit_events WHERE credential_id = ?')
      .get(credentialId) as {
      n: number;
    }
  ).n;
  const rows = db
    .prepare(
      `SELECT id, entity_type, entity_id, action, at_utc, source, actor, before_json, after_json
         FROM audit_events WHERE credential_id = ?
        ORDER BY at_utc DESC, rowid DESC LIMIT ? OFFSET ?`,
    )
    .all(credentialId, pageSize, (page - 1) * pageSize) as AuditRow[];
  return {
    items: rows.map(({ before_json, after_json, ...row }) => ({
      ...row,
      before: before_json ? (JSON.parse(before_json) as unknown) : null,
      after: after_json ? (JSON.parse(after_json) as unknown) : null,
    })),
    page,
    page_size: pageSize,
    total,
  };
}
