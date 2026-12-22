import { existsSync } from 'node:fs';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { UPLOAD_LIMIT_BYTES } from '../shared/limits';
import { enforceTable } from './api/register';
import { patternOf, ROUTES, type RouteDef } from './api/table';
import { type AuthServices, createAuthServices, registerAuth } from './auth/plugin';
import { registerErrorHandler } from './http/errors';
import { registerGuards } from './http/guards';
import { registerSecurityHeaders } from './http/headers';
import { registerApiVersioning, rewriteVersionedUrl } from './http/versioning';
import { Outbox } from './notify/outbox';
import { registerAlertRoutes } from './routes/alerts';
import { registerInstanceRoutes } from './routes/instance';
import { registerRegistryRoutes } from './routes/registry';
import type { Runtime } from './runtime';

export type AppDeps = {
  runtime: Runtime;
  outbox?: Outbox;
  /** Injected in tests; built from the configuration otherwise. */
  auth?: AuthServices;
  /** Sign-in clock. Sessions follow real time even when the demo clock is fixed. */
  now?: () => Date;
};

/** Addresses of the single-page application: each one returns the same shell. */
export const PAGES = [
  '/credentials',
  '/credentials/new',
  '/credentials/:id',
  '/credentials/:id/rotate',
  '/projects',
  '/teams',
  '/alerts',
  '/archives',
  '/import',
  '/settings',
  '/settings/:section',
];

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { runtime } = deps;
  const { config } = runtime;
  const app = Fastify({
    logger: false,
    trustProxy: config.trustProxy,
    bodyLimit: config.bodyLimitBytes,
    // `/api/v1/...` is the versioned API; routes are registered once under
    // `/api/...` and the unversioned form stays as a deprecated alias.
    rewriteUrl: (request) => rewriteVersionedUrl(request.url ?? '/'),
  });

  registerApiVersioning(app);
  const now = deps.now ?? (() => new Date());
  registerSecurityHeaders(app, config);
  registerGuards(app, config);
  registerErrorHandler(app);
  enforceTable(app);
  await registerAuth(app, config, deps.auth ?? createAuthServices(config, runtime.dataDir), now);

  await app.register(multipart, {
    limits: { fileSize: UPLOAD_LIMIT_BYTES, files: 1, fields: 10, fieldSize: 16 * 1024 },
  });
  const outbox = deps.outbox ?? new Outbox(runtime);
  registerRegistryRoutes(app, runtime);
  registerAlertRoutes(app, runtime, outbox);
  registerInstanceRoutes(app, runtime, outbox, now);

  if (existsSync(config.webDistDir)) {
    await app.register(fastifyStatic, { root: config.webDistDir });
    for (const folder of ['assets', 'fonts']) {
      app.get(`/${folder}/*`, (request, reply) =>
        reply.sendFile(
          `${folder}/${decodeURIComponent(String((request.params as Record<string, unknown>)['*']))}`,
        ),
      );
    }
    for (const page of PAGES) app.get(page, (_request, reply) => reply.sendFile('index.html'));
  }

  // A documented route without a handler is a broken promise: refuse to start.
  app.addHook('onReady', async () => {
    for (const [id, def] of Object.entries(ROUTES) as [string, RouteDef][]) {
      if (!app.hasRoute({ method: def.method, url: patternOf(def) })) {
        throw new Error(`route ${id} has no handler`);
      }
    }
  });
  return app;
}
