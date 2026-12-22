import { readFileSync } from 'node:fs';
import { Validator } from '@seriousme/openapi-schema-validator';
import { describe, expect, it } from 'vitest';
import { openApiDocument } from '../../src/server/api/openapi';
import { publicPathOf, ROUTES, type RouteDef } from '../../src/server/api/table';
import { APP_VERSION } from '../../src/shared/version';
import { createHarness } from '../helpers/harness';

describe('A14: OpenAPI contract', () => {
  it('is a valid 3.1 document that covers every route', async () => {
    const document = openApiDocument() as {
      paths: Record<string, Record<string, { operationId: string }>>;
    };
    const result = await new Validator().validate(structuredClone(document));
    expect(result.valid, JSON.stringify(result.errors ?? '').slice(0, 2000)).toBe(true);
    const documented = Object.entries(document.paths).flatMap(([path, methods]) =>
      Object.keys(methods).map((method) => `${method.toUpperCase()} ${path}`),
    );
    const expected = (Object.values(ROUTES) as RouteDef[]).map(
      (def) => `${def.method} ${publicPathOf(def).replace(/:(\w+)/g, '{$1}')}`,
    );
    expect(documented.sort()).toEqual(expected.sort());
    const ids = Object.values(document.paths).flatMap((methods) =>
      Object.values(methods).map((item) => item.operationId),
    );
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('refuses to register an API route that the table ignores', async () => {
    const h = await createHarness();
    void h;
    const { default: Fastify } = await import('fastify');
    const { enforceTable } = await import('../../src/server/api/register');
    const app = Fastify();
    enforceTable(app);
    expect(() => app.get('/api/secret-door', () => 'x')).toThrow(/table/);
  });

  it('serves both guides to a signed-in reader', async () => {
    const h = await createHarness();
    const token = h.token('read');
    expect((await h.call('GET', '/openapi.json', undefined, { token })).json()).toEqual(
      JSON.parse(JSON.stringify(openApiDocument())),
    );
    const text = (await h.call('GET', '/llms.txt', undefined, { token })).body;
    expect(text).toContain('GET /api/v1/credentials');
    expect(text).not.toContain('mcp-policy');
  });

  it('announces the version of the package', () => {
    const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    expect(APP_VERSION).toBe(version);
  });
});
