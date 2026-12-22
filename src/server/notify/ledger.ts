import { join } from 'node:path';
import Database from 'better-sqlite3';
import { ensurePrivateFile } from '../db/database';

/**
 * What already left for Slack. It lives in its own file, outside backups: a
 * restored registry finds here the messages sent since, and does not repeat them.
 */
export class Ledger {
  private constructor(private readonly db: Database.Database) {}

  static open(dataDir: string): Ledger {
    const path = join(dataDir, 'delivery-ledger.sqlite');
    ensurePrivateFile(path);
    const db = new Database(path);
    db.pragma('journal_mode = WAL');
    // A lost row means a duplicate message: pay for the full sync.
    db.pragma('synchronous = FULL');
    db.exec(
      'CREATE TABLE IF NOT EXISTS sent_messages (dedupe_key TEXT PRIMARY KEY, sent_at TEXT NOT NULL) STRICT',
    );
    return new Ledger(db);
  }

  has(key: string): boolean {
    return (
      this.db.prepare('SELECT 1 FROM sent_messages WHERE dedupe_key = ?').get(key) !== undefined
    );
  }

  record(keys: string[], sentAt: string): void {
    const insert = this.db.prepare(
      'INSERT OR IGNORE INTO sent_messages (dedupe_key, sent_at) VALUES (?, ?)',
    );
    this.db.transaction(() => {
      for (const key of keys) insert.run(key, sentAt);
    })();
  }

  /** Self-check: writes, reads and removes a probe row. */
  probe(at: string): boolean {
    this.record(['probe'], at);
    const found = this.has('probe');
    this.db.prepare("DELETE FROM sent_messages WHERE dedupe_key = 'probe'").run();
    return found;
  }

  close(): void {
    this.db.close();
  }
}
