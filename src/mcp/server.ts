import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { defaultDataDir } from '../server/config';
import { APP_VERSION } from '../shared/version';
import { BackendClient } from './backend-client';
import { ApprovalDesk, FORM_TIMEOUT_MS } from './code-mode/approval';
import { registerCodeMode } from './code-mode/register';
import { AdapterLimiter } from './rate-limit';

const envDataDir = process.env.BLASON_DATA_DIR;
const dataDir = envDataDir && envDataDir.trim() !== '' ? envDataDir : defaultDataDir(process.env);

// Code Mode is the only mode: the host sees `search_api` and `execute`, and
// every operation is a `blason.<operation>()` call inside the sandbox.
const mode = (process.env.BLASON_MCP_MODE ?? 'code').trim() || 'code';
if (mode !== 'code') {
  process.stderr.write(
    `BLASON_MCP_MODE=${JSON.stringify(mode.slice(0, 40))} is not supported: the MCP server always runs in Code Mode. Remove the variable.\n`,
  );
  process.exit(2);
}

const client = new BackendClient(dataDir);
const limiter = new AdapterLimiter();
const desk = new ApprovalDesk(client);

serveStdio(() => {
  const server = new McpServer(
    { name: 'blason', version: APP_VERSION },
    { inputRequired: { roundTimeoutMs: FORM_TIMEOUT_MS } },
  );
  registerCodeMode(server, client, limiter, client.policy(), desk);
  return server;
});
