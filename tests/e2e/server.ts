import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEMO_NOW, seedDemo } from '../../scripts/demo-data';
import { buildApp } from '../../src/server/app';
import { startingClock } from '../../src/server/clock';
import { loadConfig } from '../../src/server/config';
import { openDatabase } from '../../src/server/db/database';
import { startWorker } from '../../src/server/engine/scheduler';
import { effectivePolicy } from '../../src/server/mcp/policy-store';
import { Ledger } from '../../src/server/notify/ledger';
import { Outbox } from '../../src/server/notify/outbox';
import { Runtime } from '../../src/server/runtime';
import { OperationGate } from '../../src/server/storage/operation-gate';
import { canonicalDataDir, ensurePrivateDir } from '../../src/server/storage/paths';
import { writeRuntimeFiles } from '../../src/server/storage/runtime-files';
import { FakeSlack } from '../helpers/fake-slack';

/**
 * The real application and the built pages, with demo data and a fake Slack.
 * A second port, outside the application, plays the AI and moves the sign-in clock.
 */
const env = { BLASON_AUTH_MODE: 'code', BLASON_SECRET_SLACK: 'fictional-bot-value' };
const dataDir = canonicalDataDir(mkdtempSync(join(tmpdir(), 'blason-e2e-')));
ensurePrivateDir(dataDir);
await seedDemo(dataDir);

const runtime = new Runtime(
  loadConfig(env, { dataDir }),
  startingClock(DEMO_NOW),
  dataDir,
  new OperationGate(),
  openDatabase(join(dataDir, 'blason.sqlite')),
  Ledger.open(dataDir),
  new FakeSlack().transport,
  env,
);
runtime.mcpToken = writeRuntimeFiles(dataDir, {
  origin: runtime.config.localOrigin,
  epoch: runtime.engineEpoch,
  policy: effectivePolicy(runtime),
});
const outbox = new Outbox(runtime);
let ahead = 0;
const app = await buildApp({ runtime, outbox, now: () => new Date(Date.now() + ahead) });
startWorker(runtime, outbox);
await app.listen({ host: '127.0.0.1', port: runtime.config.port });

createServer((request, response) => {
  if (request.url === '/later') {
    ahead += 16 * 60_000;
    response.end('ok');
    return;
  }
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    void app
      .inject({
        method: 'POST',
        url: '/internal/mcp/dispatch',
        headers: {
          host: '127.0.0.1:4327',
          'content-type': 'application/json',
          'x-blason-mcp-token': runtime.mcpToken,
        },
        payload: Buffer.concat(chunks).toString('utf8'),
      })
      .then((answer) => {
        response.statusCode = answer.statusCode;
        response.end(answer.body);
      });
  });
}).listen(4328, '127.0.0.1');

const stop = () => {
  rmSync(dataDir, { recursive: true, force: true });
  process.exit(0);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
