import { createHash } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { IDEMPOTENCY_TTL_MS } from '../../shared/limits';
import { currentActor } from '../context';
import { withRegistryMutation } from '../db/database';
import { AppError } from '../http/errors';
import type { Runtime } from '../runtime';

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

/**
 * Replays the stored answer when a script sends the same call twice. The key is
 * hashed with its author and address, and saved with the change itself.
 */
export function idempotent<T>(rt: Runtime, request: FastifyRequest, run: () => T): T {
  const header = request.headers['idempotency-key'];
  if (header === undefined) return run();
  if (typeof header !== 'string' || header.length < 1 || header.length > 200) {
    throw new AppError(422, 'validation_error', 'Idempotency-Key holds 1 to 200 characters', {
      'Idempotency-Key': ['invalid_length'],
    });
  }
  const key = sha256(JSON.stringify([currentActor('api'), request.method, request.url, header]));
  const requestHash = sha256(JSON.stringify(request.body ?? null));
  return withRegistryMutation(rt, (tx) => {
    tx.db
      .prepare('DELETE FROM idempotency_keys WHERE key = ? AND expires_at <= ?')
      .run(key, tx.nowUtc);
    const known = tx.db
      .prepare('SELECT request_hash, response_json FROM idempotency_keys WHERE key = ?')
      .get(key) as { request_hash: string; response_json: string } | undefined;
    if (known) {
      if (known.request_hash !== requestHash) {
        throw new AppError(
          409,
          'idempotency_conflict',
          'This Idempotency-Key was used with other content',
        );
      }
      return JSON.parse(known.response_json) as T;
    }
    const result = run();
    tx.db
      .prepare(
        'INSERT INTO idempotency_keys (key, request_hash, response_json, expires_at) VALUES (?, ?, ?, ?)',
      )
      .run(
        key,
        requestHash,
        JSON.stringify(result),
        new Date(Date.parse(tx.nowUtc) + IDEMPOTENCY_TTL_MS).toISOString(),
      );
    return result;
  });
}
