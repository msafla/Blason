import { join } from 'node:path';
import { buildApp } from './app';
import { recoverOnStartup } from './backups/recovery';
import { startingClock, systemClock } from './clock';
import { loadConfig } from './config';
import { type DatabaseHandle, openDatabase } from './db/database';
import { runDiagnostics } from './diagnostics/diagnostics';
import { bootstrapRegistry } from './domain/bootstrap';
import { startWorker, tick } from './engine/scheduler';
import { networkTransport } from './http/egress';
import { effectivePolicy } from './mcp/policy-store';
import { Ledger } from './notify/ledger';
import { Outbox } from './notify/outbox';
import { Runtime } from './runtime';
import { acquireInstanceLock, type InstanceLock } from './storage/instance-lock';
import { OperationGate } from './storage/operation-gate';
import { canonicalDataDir, ensurePrivateDir } from './storage/paths';
import { writeRuntimeFiles } from './storage/runtime-files';

/** Day of the fictional data; see scripts/demo-data.ts. */
const DEMO_NOW = '2026-12-22T09:30:00.000Z';

const config = loadConfig(process.env);
const clock = config.mode === 'demo' ? startingClock(DEMO_NOW) : systemClock();

const dataDir = canonicalDataDir(config.dataDir);
ensurePrivateDir(dataDir);
const lock: InstanceLock = await acquireInstanceLock(dataDir);

let runtime: Runtime | undefined;
let db: DatabaseHandle | undefined;
let ledger: Ledger | undefined;
let stopWorker: (() => void) | undefined;
let closing = false;

async function shutdown(exitCode = 0): Promise<void> {
  if (closing) return;
  closing = true;
  try {
    stopWorker?.();
    // A restore replaces the handle: close the one in use.
    (runtime?.db ?? db)?.close();
    ledger?.close();
  } finally {
    await lock.release().catch(() => undefined);
  }
  process.exit(exitCode);
}

try {
  // Finish or roll back an interrupted restore before opening the database.
  recoverOnStartup(dataDir);

  db = openDatabase(join(dataDir, 'blason.sqlite'));
  ledger = Ledger.open(dataDir);
  runtime = new Runtime(config, clock, dataDir, new OperationGate(), db, ledger, networkTransport);
  bootstrapRegistry(runtime);
  runtime.mcpToken = writeRuntimeFiles(dataDir, {
    origin: config.localOrigin,
    epoch: runtime.engineEpoch,
    policy: effectivePolicy(runtime),
  });
  const active = runtime;
  const outbox = new Outbox(active);
  const app = await buildApp({ runtime: active, outbox });

  process.on('SIGTERM', () => void shutdown(0));
  process.on('SIGINT', () => void shutdown(0));
  void lock.compromised.then(() => shutdown(1));

  await app.listen({ host: config.listenHost, port: config.port });

  // A day missed while the machine was off is caught up before anything else.
  await active.gate.runExclusive(() => tick(active));
  stopWorker = startWorker(active, outbox);
  await runDiagnostics(active, outbox, { sendTest: false }).catch((error: Error) => {
    process.stderr.write(`diagnostics_failed ${error.name}\n`);
  });
} catch (error) {
  process.stderr.write(`${(error as Error).stack ?? String(error)}\n`);
  await shutdown(1);
}
