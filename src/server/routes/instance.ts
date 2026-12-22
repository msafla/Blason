import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AssistantDecisionSchema, type BackupDto, type Page } from '../../shared/schemas';
import { llmsText, openApiDocument } from '../api/openapi';
import { route } from '../api/register';
import { requireRecentCode } from '../auth/plugin';
import { createBackup } from '../backups/backup';
import { listManifests, toBackupDto } from '../backups/catalog';
import { createRestorePreview, restoreBackup } from '../backups/restore';
import { runDiagnostics } from '../diagnostics/diagnostics';
import { countDead } from '../domain/connectors';
import { lastTickOn } from '../engine/scheduler';
import { AppError, parseGuarded, parseInput } from '../http/errors';
import {
  applyImport,
  cancelImport,
  previewImport,
  readPreview,
  uploadImport,
} from '../imports/import';
import { decideInAssistant, dispatchMcp } from '../mcp/dispatch';
import { getMcpPolicy, updateMcpPolicy } from '../mcp/policy-store';
import { approveProposal, getProposal, listProposals, rejectProposal } from '../mcp/proposals';
import type { Outbox } from '../notify/outbox';
import type { Runtime } from '../runtime';

const DispatchBody = z.object({ operation: z.string(), input: z.unknown().optional() }).strict();

function isLoopback(address: string | undefined): boolean {
  if (!address) return false;
  return address === '::1' || address.startsWith('127.') || address.startsWith('::ffff:127.');
}

function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function registerInstanceRoutes(
  app: FastifyInstance,
  rt: Runtime,
  outbox: Outbox,
  now: () => Date,
): void {
  // --- Service ---------------------------------------------------------------------
  route(app, rt, 'health', () => {
    if (rt.gate.isMaintenance()) {
      return {
        status: 'maintenance',
        schema_version: rt.db.schemaVersion,
        last_tick_on: null,
        dead_deliveries: 0,
        diagnostics: rt.diagnostics?.status ?? null,
      };
    }
    const dead = countDead(rt);
    const degraded = dead > 0 || rt.diagnostics?.status === 'failed';
    return {
      status: degraded ? 'degraded' : 'ok',
      schema_version: rt.db.schemaVersion,
      last_tick_on: lastTickOn(rt),
      dead_deliveries: dead,
      diagnostics: rt.diagnostics?.status ?? null,
    };
  });
  route(app, rt, 'openapi.root', openApiDocument);
  route(app, rt, 'openapi', openApiDocument);
  route(app, rt, 'llms.txt', ({ reply }) => {
    reply.type('text/plain; charset=utf-8');
    return llmsText(rt.config.publicUrl);
  });

  route(app, rt, 'diagnostics.run', ({ body }) =>
    runDiagnostics(rt, outbox, { sendTest: body.send_test }),
  );
  route(
    app,
    rt,
    'diagnostics.latest',
    ({ reply }) =>
      // Fastify sends an empty body for null: write the JSON value.
      rt.diagnostics ?? reply.type('application/json').send('null'),
  );

  // --- Imports ------------------------------------------------------------------------
  route(app, rt, 'imports.upload', async ({ request }) => {
    if (!request.isMultipart()) {
      throw new AppError(415, 'unsupported_media_type', 'Send the file as multipart/form-data');
    }
    let file: { name: string; content: Buffer } | null = null;
    let acknowledged = false;
    for await (const part of request.parts()) {
      if (part.type === 'file') {
        const content = await part.toBuffer();
        if (part.fieldname === 'file') file = { name: part.filename, content };
      } else if (part.fieldname === 'acknowledge_not_secret') {
        acknowledged = part.value === 'true';
      }
    }
    if (!file) throw new AppError(422, 'file_required', 'Send a file', { file: ['required'] });
    return uploadImport(rt, file.name, file.content, acknowledged);
  });
  route(app, rt, 'imports.mapping', ({ params, body }) => previewImport(rt, params.id, body));
  route(app, rt, 'imports.preview', ({ params }) => readPreview(rt, params.id));
  route(app, rt, 'imports.apply', ({ params }) => applyImport(rt, params.id));
  route(app, rt, 'imports.cancel', ({ params }) => {
    cancelImport(rt, params.id);
    return { ok: true };
  });

  // --- Backups -------------------------------------------------------------------------
  route(app, rt, 'backups.list', ({ query: { page, page_size } }): Page<BackupDto> => {
    const all = listManifests(rt.dataDir);
    return {
      items: all.slice((page - 1) * page_size, page * page_size).map(toBackupDto),
      page,
      page_size,
      total: all.length,
    };
  });
  route(app, rt, 'backups.create', () => createBackup(rt, 'manual'));
  route(app, rt, 'backups.preview', ({ params }) => createRestorePreview(rt, params.id));
  route(app, rt, 'backups.restore', async ({ params, body }) => {
    const result = await restoreBackup(rt, params.id, body.preview_id);
    rt.wakeOutbox();
    return result;
  });

  // --- AI --------------------------------------------------------------------------------
  route(app, rt, 'mcp.policy.get', () => getMcpPolicy(rt));
  route(app, rt, 'mcp.policy.put', ({ body }) => updateMcpPolicy(rt, body));
  route(app, rt, 'proposals.list', ({ query }) => listProposals(rt, query));
  route(app, rt, 'proposals.get', ({ params }) => getProposal(rt, params.id));
  const assertSignIn = () => {
    if (rt.config.auth.mode === 'open') {
      throw new AppError(403, 'mcp_writes_disabled', 'AI writes are off without a sign-in');
    }
  };
  route(app, rt, 'proposals.approve', ({ request, params, body }) => {
    assertSignIn();
    requireRecentCode(request, rt.config, now());
    return approveProposal(rt, params.id, body.items);
  });
  route(app, rt, 'proposals.reject', ({ params }) => {
    assertSignIn();
    return rejectProposal(rt, params.id);
  });

  // Internal routes: never reachable from a browser.
  const assertAdapter = (request: FastifyRequest) => {
    if (request.headers.origin !== undefined) {
      throw new AppError(403, 'origin_forbidden', 'Origin is not allowed on the internal dispatch');
    }
    if (Object.keys(request.headers).some((key) => key.toLowerCase().startsWith('sec-fetch-'))) {
      throw new AppError(403, 'fetch_metadata_forbidden', 'Fetch metadata is not allowed');
    }
    // The MCP server runs next to the backend: refuse anything that did not
    // come from the loopback interface, even with the token, so a reverse
    // proxy never exposes this route.
    if (!isLoopback(request.socket.remoteAddress)) {
      throw new AppError(403, 'not_loopback', 'The internal dispatch only accepts local calls');
    }
    const token = request.headers['x-blason-mcp-token'];
    if (!rt.mcpToken || typeof token !== 'string' || !sameSecret(token, rt.mcpToken)) {
      throw new AppError(403, 'invalid_token', 'Invalid MCP token');
    }
  };
  app.post('/internal/mcp/dispatch', async (request) => {
    assertAdapter(request);
    const { operation, input } = parseInput(DispatchBody, request.body);
    return dispatchMcp(app, rt, operation, input ?? {});
  });
  app.post('/internal/mcp/decide', async (request) => {
    assertAdapter(request);
    return decideInAssistant(rt, parseGuarded(AssistantDecisionSchema, request.body));
  });
}
