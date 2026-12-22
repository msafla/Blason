import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { PREVIEW_TTL_MS } from '../../shared/limits';
import { openDatabase, withRegistryMutation } from '../db/database';
import { CURRENT_SCHEMA_VERSION } from '../db/migrate';
import { AppError } from '../http/errors';
import { effectivePolicy } from '../mcp/policy-store';
import type { Runtime } from '../runtime';
import { ensurePrivateDir } from '../storage/paths';
import { writeRuntimeFiles } from '../storage/runtime-files';
import { createBackup } from './backup';
import { backupSqlitePath, readManifest, sha256File, verifySqliteFile } from './catalog';
import { type RestoreJournal, type RestorePhase, removeJournal, writeJournal } from './recovery';

export function restoresDir(dataDir: string): string {
  return join(dataDir, 'restores');
}

type RestorePreviewRow = {
  id: string;
  backup_id: string;
  base_fingerprint: string;
  source_hash_sha256: string;
  engine_epoch: string;
  expires_at: string;
  consumed_at: string | null;
};

type Counts = { credentials: number; versions: number; audit_events: number };
export type RestorePreviewDto = {
  id: string;
  backup_id: string;
  source_hash_sha256: string;
  schema_version: number;
  expires_at: string;
  losses: Counts;
};

export type RestoreResult = { restored: true; feed_id: string };

export type RestoreHooks = { onPhase?: (phase: RestorePhase) => void };

function counts(db: Database.Database): Counts {
  const count = (table: string) =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  return {
    credentials: count('credentials'),
    versions: count('credential_versions'),
    audit_events: count('audit_events'),
  };
}

/** Every business change writes an audit row, so their number identifies a state. */
const fingerprint = (db: Database.Database): string => String(counts(db).audit_events);

/** Rules that the SQL constraints cannot express alone. */
function assertInvariants(db: Database.Database): void {
  const { n } = db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM credentials c
                WHERE NOT EXISTS (SELECT 1 FROM credential_versions v WHERE v.credential_id = c.id))
            + (SELECT COUNT(*) FROM credentials c JOIN credential_versions v ON v.credential_id = c.id
                WHERE c.status = 'closed' AND v.state <> 'revoked')
            + (SELECT COUNT(*) FROM alerts al JOIN credential_versions v ON v.id = al.version_id
                WHERE v.state = 'revoked' AND al.state <> 'resolved')
            + ((SELECT COUNT(*) FROM alert_policies WHERE is_default = 1) <> 1)
            + ((SELECT COUNT(*) FROM alert_settings) <> 1) AS n`,
    )
    .get() as { n: number };
  if (n > 0) throw new Error('restore_invariant_violation');
}

/** Leaves out what belongs to the past instance, and voids every event cursor. */
function prepareCandidate(db: Database.Database): string {
  const feed = randomUUID();
  db.exec(
    'DELETE FROM import_runs; DELETE FROM mcp_proposals; DELETE FROM restore_previews; DELETE FROM idempotency_keys;',
  );
  db.prepare('UPDATE instance_state SET feed_id = ? WHERE id = 1').run(feed);
  return feed;
}

export function createRestorePreview(runtime: Runtime, backupId: string): RestorePreviewDto {
  const manifest = readManifest(runtime.dataDir, backupId);
  if (!manifest) throw new AppError(404, 'backup_not_found', 'Backup not found');
  if (manifest.schema_version > CURRENT_SCHEMA_VERSION) {
    throw new AppError(422, 'schema_too_new', 'Backup schema is newer than current');
  }
  const path = backupSqlitePath(runtime.dataDir, backupId);
  if (!existsSync(path) || sha256File(path) !== manifest.sha256) {
    throw new AppError(422, 'backup_corrupt', 'Backup failed verification');
  }

  // Read-only: a preview must leave the file and its checksum untouched.
  const backupDb = new Database(path, { readonly: true, fileMustExist: true });
  let losses: Counts;
  try {
    const before = counts(backupDb);
    const now = counts(runtime.db.db);
    losses = {
      credentials: Math.max(0, now.credentials - before.credentials),
      versions: Math.max(0, now.versions - before.versions),
      audit_events: Math.max(0, now.audit_events - before.audit_events),
    };
  } finally {
    backupDb.close();
  }

  const id = randomUUID();
  const now = runtime.clock.nowUtc();
  const expiresAt = new Date(Date.parse(now) + PREVIEW_TTL_MS).toISOString();
  runtime.db.db
    .prepare(
      `INSERT INTO restore_previews
         (id, backup_id, base_fingerprint, source_hash_sha256, engine_epoch, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      backupId,
      fingerprint(runtime.db.db),
      manifest.sha256,
      runtime.engineEpoch,
      expiresAt,
      now,
    );

  return {
    id,
    backup_id: backupId,
    source_hash_sha256: manifest.sha256,
    schema_version: manifest.schema_version,
    expires_at: expiresAt,
    losses,
  };
}

export async function restoreBackup(
  runtime: Runtime,
  backupId: string,
  previewId: string,
  hooks: RestoreHooks = {},
): Promise<RestoreResult> {
  const preview = runtime.db.db
    .prepare('SELECT * FROM restore_previews WHERE id = ? AND backup_id = ?')
    .get(previewId, backupId) as RestorePreviewRow | undefined;
  if (!preview) throw new AppError(404, 'preview_not_found', 'Restore preview not found');
  if (preview.consumed_at) throw new AppError(409, 'preview_consumed', 'Preview already consumed');
  if (preview.engine_epoch !== runtime.engineEpoch) {
    throw new AppError(409, 'preview_stale', 'Preview belongs to a previous epoch');
  }
  if (Date.parse(preview.expires_at) <= Date.parse(runtime.clock.nowUtc())) {
    throw new AppError(409, 'preview_expired', 'Preview expired');
  }

  const manifest = readManifest(runtime.dataDir, preview.backup_id);
  if (!manifest) throw new AppError(404, 'backup_not_found', 'Backup not found');
  const sourcePath = backupSqlitePath(runtime.dataDir, preview.backup_id);
  if (
    !existsSync(sourcePath) ||
    sha256File(sourcePath) !== manifest.sha256 ||
    manifest.sha256 !== preview.source_hash_sha256
  ) {
    throw new AppError(409, 'backup_changed', 'Backup content changed since preview');
  }

  return runtime.gate.runMaintenance(async () => {
    // Checked under the gate: nothing can change between this line and the swap.
    if (fingerprint(runtime.db.db) !== preview.base_fingerprint) {
      throw new AppError(409, 'preview_stale', 'The registry changed since the preview');
    }
    // 1. pre_restore backup, verified before anything is swapped.
    await createBackup(runtime, 'pre_restore');

    // 2. prepare and verify the candidate.
    ensurePrivateDir(restoresDir(runtime.dataDir));
    const candidateId = randomUUID();
    const candidatePath = join(restoresDir(runtime.dataDir), `${candidateId}.candidate.sqlite`);
    copyFileSync(sourcePath, candidatePath);
    const candidate = openDatabase(candidatePath);
    let feed: string;
    try {
      feed = prepareCandidate(candidate.db);
      assertInvariants(candidate.db);
      candidate.db.pragma('wal_checkpoint(TRUNCATE)');
    } finally {
      candidate.close();
    }
    verifySqliteFile(candidatePath);

    // 3. checkpoint, close, hash and journal `prepared`.
    const mainPath = join(runtime.dataDir, 'blason.sqlite');
    runtime.db.db.pragma('wal_checkpoint(TRUNCATE)');
    runtime.db.close();

    const previousId = randomUUID();
    const previousPath = join(restoresDir(runtime.dataDir), `${previousId}.previous.sqlite`);
    const baseJournal: RestoreJournal = {
      phase: 'prepared',
      candidate_id: candidateId,
      previous_id: previousId,
      candidate_path: candidatePath,
      previous_path: previousPath,
      main_path: mainPath,
      candidate_hash: sha256File(candidatePath),
      previous_hash: sha256File(mainPath),
      updated_at: runtime.clock.nowUtc(),
    };
    writeJournal(runtime.dataDir, baseJournal);
    hooks.onPhase?.('prepared');

    // 4. two renames, journaling each phase.
    renameSync(mainPath, previousPath);
    writeJournal(runtime.dataDir, { ...baseJournal, phase: 'old_moved' });
    hooks.onPhase?.('old_moved');
    renameSync(candidatePath, mainPath);
    writeJournal(runtime.dataDir, { ...baseJournal, phase: 'new_installed' });
    hooks.onPhase?.('new_installed');

    // 5. reopen, audit, new epoch, journal `committed`.
    const reopened = openDatabase(mainPath);
    runtime.replaceDatabase(reopened);
    verifySqliteFile(mainPath);
    withRegistryMutation(runtime, (tx) =>
      tx.audit({
        entity_type: 'database',
        entity_id: preview.backup_id,
        action: 'restore_completed',
        after: { backup_id: preview.backup_id },
      }),
    );
    const newEpoch = runtime.renewEpoch();
    runtime.mcpToken = writeRuntimeFiles(runtime.dataDir, {
      origin: runtime.config.localOrigin,
      epoch: newEpoch,
      policy: effectivePolicy(runtime),
    });
    writeJournal(runtime.dataDir, {
      ...baseJournal,
      phase: 'committed',
      engine_epoch: newEpoch,
    });
    hooks.onPhase?.('committed');

    // 6. cleanup.
    rmSync(previousPath, { force: true });
    rmSync(`${previousPath}-wal`, { force: true });
    rmSync(`${previousPath}-shm`, { force: true });
    removeJournal(runtime.dataDir);

    return { restored: true, feed_id: feed };
  });
}
