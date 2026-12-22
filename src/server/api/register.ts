import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import { AppError, parseGuarded } from '../http/errors';
import type { Runtime } from '../runtime';
import { findRoute, patternOf, ROUTES, type RouteDef, type RouteId } from './table';

type Out<D, K extends keyof RouteDef> =
  D extends Record<K, infer S extends z.ZodType> ? z.output<S> : undefined;

export type Call<I extends RouteId> = {
  params: (typeof ROUTES)[I] extends { params: z.ZodType }
    ? Out<(typeof ROUTES)[I], 'params'>
    : { id: string };
  query: Out<(typeof ROUTES)[I], 'query'>;
  body: Out<(typeof ROUTES)[I], 'body'>;
  request: FastifyRequest;
  reply: FastifyReply;
};

/** Refuses at start any `/api` route that the table does not describe. */
export function enforceTable(app: FastifyInstance): void {
  app.addHook('onRoute', (route) => {
    if (!route.url.startsWith('/api')) return;
    for (const method of [route.method].flat()) {
      if (!findRoute(method, route.url)) {
        throw new Error(`route ${method} ${route.url} is missing from src/server/api/table.ts`);
      }
    }
  });
}

/**
 * Registers one route of the table. Input is checked for pasted keys, then
 * validated; reads wait for no one, writes go through the exclusive gate.
 */
export function route<I extends RouteId>(
  app: FastifyInstance,
  runtime: Pick<Runtime, 'gate'> | null,
  id: I,
  handler: (call: Call<I>) => unknown,
): void {
  const def: RouteDef = ROUTES[id];
  // Sign-in secrets are the one input that may look like a key: they are never stored.
  const guarded = !id.startsWith('auth.code.') && id !== 'auth.ldap.login';
  const parse = <T>(schema: z.ZodType<T>, value: unknown): T =>
    guarded ? parseGuarded(schema, value) : parseSecretInput(schema, value);

  app.route({
    method: def.method,
    url: patternOf(def),
    handler: async (request, reply) => {
      const params = def.params ? parseParams(def.params, request.params) : request.params;
      const query = def.query ? parse(def.query, request.query) : undefined;
      const body = def.body ? parse(def.body, request.body ?? {}) : undefined;
      const call = { params, query, body, request, reply } as Call<I>;
      const run = () => handler(call);
      const result =
        def.ungated || !runtime
          ? await run()
          : def.method === 'GET'
            ? await runtime.gate.runRead(run)
            : await runtime.gate.runExclusive(run);
      if (reply.sent) return reply;
      if (def.status && def.status !== 302) reply.status(def.status);
      return result;
    },
  });
}

function parseParams(schema: z.ZodType, value: unknown): unknown {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new AppError(404, 'not_found', 'Resource not found');
  return parsed.data;
}

function parseSecretInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new AppError(422, 'validation_error', 'Invalid sign-in request');
  return parsed.data;
}
