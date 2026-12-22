import { randomUUID } from 'node:crypto';
import type BetterSqlite3 from 'better-sqlite3';
import type { EventDto, EventType } from '../../shared/schemas';
import { AppError } from '../http/errors';

export function insertEvent(
  db: BetterSqlite3.Database,
  type: EventType,
  data: Record<string, unknown>,
  createdAt: string,
): void {
  db.prepare('INSERT INTO events (id, type, data_json, created_at) VALUES (?, ?, ?, ?)').run(
    randomUUID(),
    type,
    JSON.stringify(data),
    createdAt,
  );
}

export function feedId(db: BetterSqlite3.Database): string {
  return (
    db.prepare('SELECT feed_id FROM instance_state WHERE id = 1').get() as { feed_id: string }
  ).feed_id;
}

/**
 * Events after a cursor. A restored backup rewinds the numbering, so its new
 * feed identifier makes every older cursor fail loudly instead of skipping.
 */
export function readEvents(
  db: BetterSqlite3.Database,
  query: { after: number; feed?: string | undefined; limit: number },
): { items: EventDto[]; next_after: number; feed_id: string } {
  const feed = feedId(db);
  const last = (
    db
      .prepare("SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'events'), 0) AS n")
      .get() as {
      n: number;
    }
  ).n;
  if ((query.feed !== undefined && query.feed !== feed) || query.after > last) {
    throw new AppError(
      410,
      'cursor_reset',
      'A backup was restored: read /alerts and /credentials again, then start from after=0',
    );
  }
  const rows = db
    .prepare(
      'SELECT seq, id, type, created_at, data_json FROM events WHERE seq > ? ORDER BY seq LIMIT ?',
    )
    .all(query.after, query.limit) as (Omit<EventDto, 'data'> & { data_json: string })[];
  return {
    items: rows.map(({ data_json, ...row }) => ({
      ...row,
      data: JSON.parse(data_json) as Record<string, unknown>,
    })),
    next_after: rows.at(-1)?.seq ?? query.after,
    feed_id: feed,
  };
}
