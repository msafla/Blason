import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { LOCAL_CODE_MIN_LENGTH } from '../../shared/limits';
import { AppError } from '../http/errors';
import type { AuthStore } from './store';

const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60_000;
const COST = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function derive(code: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(code.normalize('NFKC'), salt, 32, COST, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });
}

/**
 * The code one person chooses at first start. It closes the whole API to
 * other programs of the machine, AI agents with a terminal included.
 */
export class LocalCode {
  /** Attempts run one at a time, so parallel guesses cannot outrun the lock. */
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly store: AuthStore) {}

  isSet(): boolean {
    return this.store.localCode() !== null;
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn);
    this.tail = run.catch(() => undefined);
    return run;
  }

  setup(code: string, now: Date): Promise<void> {
    return this.serial(async () => {
      if (this.isSet())
        throw new AppError(409, 'code_already_set', 'The local code already exists');
      await this.save(code, now);
    });
  }

  private async save(code: string, now: Date): Promise<void> {
    if ([...code].length < LOCAL_CODE_MIN_LENGTH || new Set(code).size < 4) {
      throw new AppError(
        422,
        'code_too_weak',
        `Choose at least ${LOCAL_CODE_MIN_LENGTH} characters, 4 of them different`,
        { code: ['code_too_weak'] },
      );
    }
    const salt = randomBytes(16).toString('hex');
    this.store.setLocalCode(salt, (await derive(code, salt)).toString('hex'), now);
  }

  verify(code: string, now: Date): Promise<void> {
    return this.serial(() => this.check(code, now));
  }

  private async check(code: string, now: Date): Promise<void> {
    const row = this.store.localCode();
    if (!row) throw new AppError(409, 'code_not_set', 'Choose a local code first');
    if (row.locked_until && Date.parse(row.locked_until) > now.getTime()) {
      throw new AppError(429, 'login_rate_limited', 'Too many failures: try again in 15 minutes');
    }
    if (timingSafeEqual(await derive(code, row.salt), Buffer.from(row.hash, 'hex'))) {
      if (row.failures > 0 || row.locked_until) this.store.recordCodeAttempt(0, null);
      return;
    }
    const failures = row.failures + 1;
    const locked = failures >= MAX_FAILURES;
    this.store.recordCodeAttempt(
      locked ? 0 : failures,
      locked ? new Date(now.getTime() + LOCK_MS).toISOString() : null,
    );
    throw new AppError(401, 'invalid_credentials', 'Wrong code');
  }

  change(current: string, next: string, now: Date): Promise<void> {
    return this.serial(async () => {
      await this.check(current, now);
      await this.save(next, now);
    });
  }
}
