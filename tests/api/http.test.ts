import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { CURRENT_SCHEMA_VERSION } from '../../src/server/db/migrate';
import { createHarness, HOST, ORIGIN } from '../helpers/harness';

const URL_TEAMS = '/api/v1/teams';
const TEAM = { slug: 'ok', name: 'Ok' };
let session = '';

async function makeApp(): Promise<FastifyInstance> {
  const h = await createHarness();
  session = h.session();
  return h.app;
}

function mutationHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    host: HOST,
    origin: ORIGIN,
    'x-blason-request': '1',
    'content-type': 'application/json',
    cookie: session,
    ...extra,
  };
}

describe('host boundary', () => {
  it('answers /health with the schema version', async () => {
    const app = await makeApp();
    const res = await app.inject({ method: 'GET', url: '/health', headers: { host: HOST } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      status: 'ok',
      schema_version: CURRENT_SCHEMA_VERSION,
      last_tick_on: null,
      dead_deliveries: 0,
      diagnostics: null,
    });
  });

  it('refuses a hostile Host header', async () => {
    const app = await makeApp();
    const res = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { host: 'evil.example:4327' },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe('browser mutation guards', () => {
  it('refuses a mutation with no Origin', async () => {
    const app = await makeApp();
    const res = await app.inject({
      method: 'POST',
      url: URL_TEAMS,
      headers: {
        host: HOST,
        cookie: session,
        'x-blason-request': '1',
        'content-type': 'application/json',
      },
      payload: TEAM,
    });
    expect(res.statusCode).toBe(403);
  });

  it('refuses a foreign Origin and a null Origin', async () => {
    const app = await makeApp();
    const foreign = await app.inject({
      method: 'POST',
      url: URL_TEAMS,
      headers: mutationHeaders({ origin: 'http://evil.example' }),
      payload: TEAM,
    });
    expect(foreign.statusCode).toBe(403);
    const nullOrigin = await app.inject({
      method: 'POST',
      url: URL_TEAMS,
      headers: mutationHeaders({ origin: 'null' }),
      payload: TEAM,
    });
    expect(nullOrigin.statusCode).toBe(403);
  });

  it('refuses a mutation without the X-Blason-Request header', async () => {
    const app = await makeApp();
    const res = await app.inject({
      method: 'POST',
      url: URL_TEAMS,
      headers: { host: HOST, cookie: session, origin: ORIGIN, 'content-type': 'application/json' },
      payload: TEAM,
    });
    expect(res.statusCode).toBe(403);
  });

  it('refuses a cross-site fetch', async () => {
    const app = await makeApp();
    const res = await app.inject({
      method: 'POST',
      url: URL_TEAMS,
      headers: mutationHeaders({ 'sec-fetch-site': 'cross-site' }),
      payload: TEAM,
    });
    expect(res.statusCode).toBe(403);
  });

  it('refuses a text/plain content type with 415', async () => {
    const app = await makeApp();
    const res = await app.inject({
      method: 'POST',
      url: URL_TEAMS,
      headers: mutationHeaders({ 'content-type': 'text/plain' }),
      payload: 'hello',
    });
    expect(res.statusCode).toBe(415);
  });

  it('refuses cross-site GET through Origin and Fetch Metadata', async () => {
    const app = await makeApp();
    const res = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { host: HOST, origin: 'http://evil.example', 'sec-fetch-site': 'cross-site' },
    });
    expect(res.statusCode).toBe(403);
  });

  it('lets a cross-site top-level navigation load a page, never the API', async () => {
    const app = await makeApp();
    const navigation = {
      host: HOST,
      'sec-fetch-site': 'cross-site',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'document',
    };
    const page = await app.inject({ method: 'GET', url: '/alerts', headers: navigation });
    expect(page.statusCode).not.toBe(403);
    const api = await app.inject({ method: 'GET', url: '/api/v1/teams', headers: navigation });
    expect(api.statusCode).toBe(403);
    const exported = await app.inject({
      method: 'GET',
      url: '/api/v1/exports/credentials.csv',
      headers: navigation,
    });
    expect(exported.statusCode).toBe(403);
    const framed = await app.inject({
      method: 'GET',
      url: '/alerts',
      headers: { ...navigation, 'sec-fetch-dest': 'iframe' },
    });
    expect(framed.statusCode).toBe(403);
  });

  it('accepts a well-formed mutation', async () => {
    const app = await makeApp();
    const res = await app.inject({
      method: 'POST',
      url: URL_TEAMS,
      headers: mutationHeaders(),
      payload: TEAM,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject(TEAM);
  });
});

describe('body and schema errors', () => {
  it('returns 400 for malformed JSON', async () => {
    const app = await makeApp();
    const res = await app.inject({
      method: 'POST',
      url: URL_TEAMS,
      headers: mutationHeaders(),
      payload: '{not json',
    });
    expect(res.statusCode).toBe(400);
  });

  it('returns 422 with fields for an unknown field', async () => {
    const app = await makeApp();
    const res = await app.inject({
      method: 'POST',
      url: URL_TEAMS,
      headers: mutationHeaders(),
      payload: { ...TEAM, extra: 1 },
    });
    expect(res.statusCode).toBe(422);
    const body = res.json() as { error: { code: string; fields: Record<string, string[]> } };
    expect(body.error.code).toBe('validation_error');
    expect(Object.keys(body.error.fields).length).toBeGreaterThan(0);
  });

  it('returns 413 for a body larger than 256 KiB', async () => {
    const app = await makeApp();
    const res = await app.inject({
      method: 'POST',
      url: URL_TEAMS,
      headers: mutationHeaders(),
      payload: JSON.stringify({ name: 'x'.repeat(260 * 1024) }),
    });
    expect(res.statusCode).toBe(413);
  });
});

describe('routing errors', () => {
  it('returns 405 with Allow for a known path and wrong method', async () => {
    const app = await makeApp();
    const res = await app.inject({
      method: 'PUT',
      url: URL_TEAMS,
      headers: mutationHeaders(),
      payload: {},
    });
    expect(res.statusCode).toBe(405);
    expect(res.headers.allow).toContain('GET');
  });

  it('returns JSON 404 for an unknown API route', async () => {
    const app = await makeApp();
    const res = await app.inject({
      method: 'GET',
      url: '/api/unknown',
      headers: { host: HOST, cookie: session },
    });
    expect(res.statusCode).toBe(404);
    expect(res.headers['content-type']).toContain('application/json');
  });

  it('never leaks stack, path or payload on a 500', async () => {
    const h = await createHarness();
    h.rt.db.db.exec('DROP TABLE mcp_policy');
    const res = await h.call('GET', '/mcp-policy');
    expect(res.statusCode).toBe(500);
    expect(res.json()).toMatchObject({ error: { code: 'internal_error' } });
    expect(res.body).not.toMatch(/stack|mcp_policy|\.ts|SQL/i);
  });

  it('sends the security headers', async () => {
    const h = await createHarness();
    const { headers } = await h.call('GET', '/health');
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['referrer-policy']).toBe('no-referrer');
  });

  it('never lets a cache keep an answer of the API', async () => {
    const h = await createHarness();
    expect((await h.call('GET', '/summary')).headers['cache-control']).toBe('no-store');
  });
});
