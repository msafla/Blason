import type { FastifyInstance } from 'fastify';
import { runWithPrivateContext } from '../context';
import { AppError, parseGuarded } from '../http/errors';
import type { Runtime } from '../runtime';
import { BATCH, isEnabled, isRead, isWrite, READ_OPERATIONS } from './operations';
import { effectivePolicy } from './policy-store';
import { propose } from './proposals';

const EXPORT_MAX_BYTES = 200 * 1024;

function urlOf(path: string, args: Record<string, unknown>): string {
  const rest = { ...args };
  const url = path.replace(':id', () => {
    const id = String(rest.id);
    delete rest.id;
    return encodeURIComponent(id);
  });
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(rest)) {
    if (value !== undefined && value !== null && value !== '') {
      search.set(path === '/search' && key === 'query' ? 'q' : key, String(value));
    }
  }
  const text = search.toString();
  return `/api${url}${text ? `?${text}` : ''}`;
}

/**
 * Executes an allowlisted operation. Reads go through the same `/api` routes
 * with an unforgeable private context; writes only record a proposal.
 */
export async function dispatchMcp(
  app: FastifyInstance,
  rt: Runtime,
  name: string,
  args: unknown,
): Promise<unknown> {
  if (!isRead(name) && !isWrite(name) && name !== BATCH) {
    throw new AppError(422, 'unknown_operation', 'Unknown operation: see search_api');
  }
  if (!isEnabled(effectivePolicy(rt), name)) {
    throw new AppError(
      403,
      'mcp_operation_disabled',
      rt.config.auth.mode === 'open' && !isRead(name)
        ? 'Writes are off without a sign-in: use BLASON_AUTH_MODE=code or team'
        : 'This permission is off: a person can enable it in Paramètres',
    );
  }
  const operation = isRead(name) ? READ_OPERATIONS[name] : null;
  rt.mcpLimiter.check(
    operation ? (operation.export ? 'export' : 'call') : 'write',
    rt.clock.monotonicMs(),
  );
  let serverError = false;
  try {
    if (!operation) {
      const data = await rt.gate.runExclusive(() =>
        runWithPrivateContext({ source: 'mcp' }, () => propose(rt, name, args)),
      );
      return { status: 'human_confirmation_required', data };
    }
    const input = parseGuarded(operation.input, args);
    const response = await runWithPrivateContext({ source: 'mcp' }, () =>
      app.inject({
        method: 'GET',
        url: urlOf(operation.path, input),
        headers: { host: `${rt.config.host}:${rt.config.port}` },
      }),
    );
    if (response.statusCode >= 400) {
      const { error } = response.json() as {
        error?: { code?: string; message?: string; fields?: Record<string, string[]> };
      };
      throw new AppError(
        response.statusCode,
        error?.code ?? 'backend_error',
        error?.message ?? 'Backend error',
        error?.fields ?? {},
      );
    }
    if (!operation.export) return { status: 'ok', data: response.json() };
    if (Buffer.byteLength(response.body, 'utf8') > EXPORT_MAX_BYTES) {
      throw new AppError(422, 'export_too_large', 'More than 200 KB: filter by team or project');
    }
    return { status: 'ok', data: { ...operation.export, content: response.body } };
  } catch (error) {
    serverError = !(error instanceof AppError) || error.statusCode >= 500;
    throw error;
  } finally {
    rt.mcpLimiter.release(serverError, rt.clock.monotonicMs());
  }
}
