import { randomUUID } from 'node:crypto';
import type { CivilDate, VersionInput, VersionPatch } from '../../shared/schemas';
import type { Tx } from '../db/database';
import { closeAlerts } from '../engine/alerts';
import { AppError } from '../http/errors';

export type DueFields = {
  expires_on: CivilDate | null;
  review_on: CivilDate | null;
  no_expiry_reason: string | null;
  revoke_by: CivilDate | null;
};

type Version = {
  issued_on: CivilDate;
  expires_on: CivilDate | null;
  review_on: CivilDate | null;
  no_expiry_reason: string | null;
  vault_url: string | null;
  key_hint: string | null;
};

function invalid(field: string, reason: string, message: string): AppError {
  return new AppError(422, 'validation_error', message, { [field]: [reason] });
}

/** An expiry date, or a review date with a reason. Never both, never neither. */
export function validateVersion(input: VersionInput, today: CivilDate): Version {
  const version: Version = {
    issued_on: input.issued_on,
    expires_on: input.expires_on ?? null,
    review_on: input.review_on ?? null,
    no_expiry_reason: input.no_expiry_reason ?? null,
    vault_url: input.vault_url ?? null,
    key_hint: input.key_hint ?? null,
  };
  if (version.issued_on > today) {
    throw invalid('issued_on', 'date_in_future', 'The key cannot be issued in the future');
  }
  if (version.expires_on === null) {
    if (version.review_on === null || version.no_expiry_reason === null) {
      throw new AppError(
        422,
        'expiry_required',
        'Give expires_on; for a key that never expires, give review_on and no_expiry_reason',
        { expires_on: ['expiry_required'] },
      );
    }
    if (version.review_on < version.issued_on) {
      throw invalid('review_on', 'before_issued_on', 'The review date precedes the issue date');
    }
    return version;
  }
  if (version.review_on !== null || version.no_expiry_reason !== null) {
    throw invalid(
      'review_on',
      'only_without_expiry',
      'review_on and no_expiry_reason are for keys without an expiry date',
    );
  }
  if (version.expires_on < version.issued_on) {
    throw invalid('expires_on', 'before_issued_on', 'The expiry date precedes the issue date');
  }
  return version;
}

export function insertVersion(tx: Tx, credentialId: string, no: number, version: Version): void {
  tx.db
    .prepare(
      `INSERT INTO credential_versions
         (id, credential_id, version_no, issued_on, expires_on, review_on, no_expiry_reason, due_set_on,
          alert_episode, vault_url, key_hint, state, created_at, updated_at)
       VALUES (@id, @credentialId, @no, @issued_on, @expires_on, @review_on, @no_expiry_reason, @today,
          @episode, @vault_url, @key_hint, 'current', @now, @now)`,
    )
    .run({
      ...version,
      id: randomUUID(),
      credentialId,
      no,
      today: tx.today,
      episode: randomUUID(),
      now: tx.nowUtc,
    });
}

/**
 * Corrects a version in place. A new due date opens a new alert episode, so
 * going back to an earlier date alerts again. Returns true when dates moved.
 */
export function updateVersionRow(
  tx: Tx,
  row: Version & DueFields & { id: string; state: string },
  patch: VersionPatch,
): boolean {
  if (row.state === 'revoked') {
    throw new AppError(409, 'version_revoked', 'A revoked version no longer changes');
  }
  if (patch.revoke_by !== undefined && row.state !== 'superseded') {
    throw invalid(
      'revoke_by',
      'only_for_a_replaced_key',
      'This key is in service: rotate it first',
    );
  }
  const merged = {
    ...row,
    ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)),
  };
  // Giving one kind of due date drops the other.
  if (patch.expires_on) {
    merged.review_on = patch.review_on ?? null;
    merged.no_expiry_reason = patch.no_expiry_reason ?? null;
  } else if (patch.review_on && patch.expires_on === undefined) {
    merged.expires_on = null;
  }
  const version = validateVersion(merged, tx.today);
  const revokeBy = patch.revoke_by ?? row.revoke_by;
  const moved =
    row.state === 'superseded'
      ? revokeBy !== row.revoke_by
      : version.expires_on !== row.expires_on ||
        version.review_on !== row.review_on ||
        version.issued_on !== row.issued_on;
  tx.db
    .prepare(
      `UPDATE credential_versions SET issued_on = @issued_on, expires_on = @expires_on,
         review_on = @review_on, no_expiry_reason = @no_expiry_reason, vault_url = @vault_url,
         key_hint = @key_hint, revoke_by = @revokeBy, updated_at = @now WHERE id = @id`,
    )
    .run({ ...version, revokeBy, now: tx.nowUtc, id: row.id });
  if (moved) {
    closeAlerts(tx, row.id);
    tx.db
      .prepare('UPDATE credential_versions SET due_set_on = ?, alert_episode = ? WHERE id = ?')
      .run(tx.today, randomUUID(), row.id);
  }
  return moved;
}
