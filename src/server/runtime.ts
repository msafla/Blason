import { randomUUID } from 'node:crypto';
import type { CivilDate, DiagnosticsDto } from '../shared/schemas';
import { type Clock, localMoment } from './clock';
import type { Config } from './config';
import type { DatabaseHandle } from './db/database';
import type { Transport } from './http/egress';
import { McpLimiter } from './mcp/limits';
import type { Ledger } from './notify/ledger';
import type { OperationGate } from './storage/operation-gate';

/**
 * Mutable process-owned runtime. The database handle and engine epoch change
 * on restore, so code reads them through this object rather than a value
 * captured at build time.
 */
export class Runtime {
  readonly mcpLimiter = new McpLimiter();
  mcpToken = '';
  engineEpoch: string = randomUUID();
  diagnostics: DiagnosticsDto | null = null;
  /** Asks the outbox to look at its queue soon; set by the background worker. */
  wakeOutbox: () => void = () => undefined;

  constructor(
    readonly config: Config,
    readonly clock: Clock,
    readonly dataDir: string,
    readonly gate: OperationGate,
    public db: DatabaseHandle,
    readonly ledger: Ledger,
    /** Replaced by a fake Slack in tests; the real one is the network. */
    readonly transport: Transport,
    readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  timezone(): string {
    const row = this.db.db.prepare('SELECT timezone FROM alert_settings WHERE id = 1').get() as
      | { timezone: string }
      | undefined;
    return row?.timezone ?? this.config.timezone;
  }

  /** Civil date in the configured zone: every due date is compared to this one. */
  today(): CivilDate {
    return localMoment(this.clock.nowUtc(), this.timezone()).date;
  }

  replaceDatabase(handle: DatabaseHandle): void {
    this.db = handle;
  }

  renewEpoch(): string {
    this.engineEpoch = randomUUID();
    return this.engineEpoch;
  }
}
