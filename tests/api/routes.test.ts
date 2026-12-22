import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { patternOf, ROUTES, type RouteDef, type RouteId } from '../../src/server/api/table';
import { sendFile } from '../helpers/files';
import {
  connector,
  createHarness,
  createKey,
  errorCode,
  type Harness,
  keyInput,
  seed,
  TODAY,
} from '../helpers/harness';

type Case = {
  /** Values of the path parameters and body of a call that succeeds. */
  path?: Record<string, string | number>;
  query?: string;
  body?: Record<string, unknown>;
  /** The body carries a revision that must match. */
  revision?: true;
  /** Revision given in the query. */
  queryRevision?: true;
};
type Make = (h: Harness) => Promise<Case> | Case;

const key = async (h: Harness) => ({ path: { id: (await createKey(h)).id } });
const versionInput = { issued_on: TODAY, expires_on: '2027-12-22' };

async function backup(h: Harness): Promise<string> {
  return (await h.ok<{ id: string }>('POST', '/backups')).id;
}

async function proposal(h: Harness): Promise<string> {
  await h.ok('PUT', '/mcp-policy', { directory_enabled: true });
  const answer = await h.dispatch('create_team', { slug: 'ia', name: 'IA' });
  return (answer.json() as { data: { id: string } }).data.id;
}

async function upload(h: Harness): Promise<string> {
  const csv =
    'nom;projet;application;équipe;environnement;permissions;émission;expiration\nA;site-vitrine;github;plateforme;production;contents:write;2026-01-01;2027-01-01\n';
  const response = await sendFile(h, 'clés.csv', csv);
  return (response.json() as { import_id: string }).import_id;
}

const MAPPING = {
  columns: {
    name: 0,
    project: 1,
    app: 2,
    team: 3,
    environment: 4,
    permissions: 5,
    issued_on: 6,
    expires_on: 7,
  },
};

async function oneAlert(h: Harness): Promise<string> {
  await createKey(h, {}, { expires_on: '2026-12-25' });
  return (await h.alerts())[0]?.id as string;
}

async function deadDelivery(h: Harness): Promise<string> {
  await connector(h);
  h.slack.reply = () => ({ json: { ok: false, error: 'channel_not_found' } });
  await oneAlert(h);
  await h.flush();
  return (await h.deliveries('&state=dead'))[0]?.id as string;
}

const directory = (
  kind: 'teams' | 'people' | 'projects' | 'apps',
  field: 'name' | 'display_name' | 'label',
) => {
  const body: Record<string, unknown> = { [field]: 'Nouveau' };
  if (kind !== 'people') body.slug = 'nouveau';
  if (kind === 'people' || kind === 'projects') body.team = 'plateforme';
  const first = async (h: Harness) => (await h.items<{ id: string }>(`/${kind}`))[0]?.id as string;
  return {
    [`${kind}.list`]: () => ({ query: '?search=a' }),
    [`${kind}.create`]: () => ({ body }),
    [`${kind}.get`]: async (h: Harness) => ({ path: { id: await first(h) } }),
    [`${kind}.patch`]: async (h: Harness) => ({
      path: { id: await first(h) },
      body: { [field]: 'Autre nom' },
      revision: true,
    }),
  } as Record<string, Make>;
};

/** One call that succeeds for each route. The matrix of sign-in routes is in tests/auth. */
const CASES: Record<string, Make> = {
  health: () => ({}),
  'openapi.root': () => ({}),
  openapi: () => ({}),
  'llms.txt': () => ({}),
  'credentials.list': () => ({ query: '?status=valid&sort=-name&page_size=10' }),
  'credentials.create': () => ({ body: keyInput() }),
  'credentials.get': key,
  'credentials.patch': async (h) => ({
    ...(await key(h)),
    body: { usage_note: 'x' },
    revision: true,
  }),
  'credentials.permissions': async (h) => ({
    ...(await key(h)),
    body: { permissions: [{ permission: 'all', level: 'admin' }] },
    revision: true,
  }),
  'credentials.version.patch': async (h) => ({
    path: { ...(await key(h)).path, no: 1 },
    body: { expires_on: '2027-02-01' },
    revision: true,
  }),
  'credentials.rotate': async (h) => ({
    ...(await key(h)),
    body: { version: versionInput, previous: { action: 'supersede', revoke_by: '2026-12-24' } },
    revision: true,
  }),
  'credentials.version.revoke': async (h) => ({
    path: { ...(await key(h)).path, no: 1 },
    body: { revoked_on: TODAY },
    revision: true,
  }),
  'credentials.close': async (h) => ({
    ...(await key(h)),
    body: { revoked_on: TODAY },
    revision: true,
  }),
  'credentials.versions': key,
  'credentials.audit': key,
  'credentials.delete': async (h) => ({ ...(await key(h)), queryRevision: true }),
  'credentials.restore': async (h) => {
    const { id } = await createKey(h);
    await h.ok('DELETE', `/credentials/${id}`);
    return { path: { id }, body: {}, revision: true };
  },
  ...directory('teams', 'name'),
  ...directory('people', 'display_name'),
  ...directory('projects', 'name'),
  ...directory('apps', 'label'),
  'policies.list': () => ({}),
  'policies.create': () => ({
    body: { name: 'Courte', thresholds: [{ days: 2, severity: 'critical', notify: ['owner'] }] },
  }),
  'policies.get': async (h) => ({
    path: { id: (await h.items<{ id: string }>('/alert-policies'))[0]?.id ?? '' },
  }),
  'policies.patch': async (h) => ({
    path: { id: (await h.items<{ id: string }>('/alert-policies'))[0]?.id ?? '' },
    body: { repeat_expired_days: 3 },
    revision: true,
  }),
  'policies.preview': async (h) => ({
    path: { id: (await h.items<{ id: string }>('/alert-policies'))[0]?.id ?? '' },
    body: { repeat_expired_days: 3 },
  }),
  'settings.alerts.get': () => ({}),
  'settings.alerts.patch': () => ({ body: { alert_time: '08:30' }, revision: true }),
  'alerts.list': () => ({ query: '?state=open&severity=critical&team=plateforme' }),
  'alerts.acknowledge': async (h) => ({ path: { id: await oneAlert(h) } }),
  'events.list': () => ({ query: '?after=0&limit=10' }),
  'connectors.list': () => ({}),
  'connectors.create': () => ({ body: { name: 'Slack' } }),
  'connectors.get': async (h) => ({ path: { id: (await connector(h)).id } }),
  'connectors.patch': async (h) => ({
    path: { id: (await connector(h)).id },
    body: { enabled: false },
    revision: true,
  }),
  'connectors.test': async (h) => ({ path: { id: (await connector(h)).id }, body: {} }),
  'deliveries.list': () => ({ query: '?state=dead' }),
  'deliveries.retry': async (h) => ({ path: { id: await deadDelivery(h) } }),
  summary: () => ({}),
  search: () => ({ query: '?q=site' }),
  'exports.csv': () => ({ query: '?team=plateforme' }),
  'exports.ics': () => ({}),
  'diagnostics.run': () => ({ body: { send_test: false } }),
  'diagnostics.latest': () => ({}),
  'imports.mapping': async (h) => ({ path: { id: await upload(h) }, body: MAPPING }),
  'imports.preview': async (h) => {
    const id = await upload(h);
    await h.ok('PUT', `/imports/${id}/mapping`, MAPPING);
    return { path: { id } };
  },
  'imports.apply': async (h) => {
    const id = await upload(h);
    await h.ok('PUT', `/imports/${id}/mapping`, MAPPING);
    return { path: { id } };
  },
  'imports.cancel': async (h) => ({ path: { id: await upload(h) } }),
  'backups.list': () => ({}),
  'backups.create': () => ({}),
  'backups.preview': async (h) => ({ path: { id: await backup(h) } }),
  'backups.restore': async (h) => {
    const id = await backup(h);
    const preview = await h.ok<{ id: string }>('POST', `/backups/${id}/restore-preview`);
    return { path: { id }, body: { preview_id: preview.id } };
  },
  'mcp.policy.get': () => ({}),
  'mcp.policy.put': () => ({ body: { rotation_enabled: true } }),
  'proposals.list': () => ({ query: '?state=pending' }),
  'proposals.get': async (h) => ({ path: { id: await proposal(h) } }),
  'proposals.approve': async (h) => ({ path: { id: await proposal(h) }, body: {} }),
  'proposals.reject': async (h) => ({ path: { id: await proposal(h) } }),
};

const routes = (Object.entries(ROUTES) as [RouteId, RouteDef][]).filter(
  ([id]) => !id.startsWith('auth.') && id !== 'imports.upload',
);

function url(def: RouteDef, given: Case): string {
  const path = patternOf(def).replace(/:(\w+)/g, (_, name: string) => String(given.path?.[name]));
  return `${path}${given.query ?? ''}`;
}

async function current(h: Harness, def: RouteDef, given: Case): Promise<number> {
  const target = url(
    { ...def, path: def.path.replace(/(:id).*/, '$1') },
    { path: given.path ?? {} },
  );
  return (await h.ok<{ revision: number }>('GET', target)).revision;
}

describe('every route', () => {
  it('has a case here', () => {
    expect(Object.keys(CASES).sort()).toEqual(routes.map(([id]) => id).sort());
  });

  it.each(routes)('%s: success, bad identifier, bad input, conflict', async (id, def) => {
    const h = await createHarness();
    await seed(h);
    const given = await (CASES[id] as Make)(h);
    const target = url(def, given);
    const revision = given.revision || given.queryRevision ? await current(h, def, given) : 0;
    const body = given.revision ? { ...given.body, revision } : given.body;

    // Refusals first: they must leave the state ready for the success.
    if (def.path.includes(':id')) {
      const wrong = url(def, { ...given, path: { ...given.path, id: 'not-an-id' } });
      expect((await h.call(def.method, wrong, body)).statusCode, 'malformed identifier').toBe(404);
      const absent = url(def, { ...given, path: { ...given.path, id: randomUUID() } });
      expect((await h.call(def.method, absent, body)).statusCode, 'unknown identifier').toBe(404);
    }
    if (def.body) {
      const bad = await h.call(def.method, target, { ...body, champ_inconnu: 1 });
      expect(bad.statusCode, 'unknown field').toBe(422);
      expect(
        Object.keys((bad.json() as { error: { fields: object } }).error.fields).length,
      ).toBeGreaterThan(0);
    }
    if (def.query) {
      const bad = await h.call(def.method, `${target}${target.includes('?') ? '&' : '?'}inconnu=1`);
      expect(bad.statusCode, 'unknown query').toBe(422);
    }
    if (given.revision) {
      const stale = await h.call(def.method, target, { ...body, revision: revision + 7 });
      expect([stale.statusCode, errorCode(stale)]).toEqual([409, 'revision_conflict']);
    }
    if (given.queryRevision) {
      const stale = await h.call(def.method, `${target}?revision=${revision + 7}`);
      expect([stale.statusCode, errorCode(stale)]).toEqual([409, 'revision_conflict']);
    }

    const done = await h.call(def.method, target, body);
    expect(done.statusCode, done.body.slice(0, 400)).toBe(def.status ?? 200);
    if (typeof def.response === 'string') {
      expect(done.headers['content-type']).toContain(def.response);
    } else {
      // The documented answer is the real one.
      const parsed = def.response.safeParse(done.json());
      expect(parsed.error?.issues ?? []).toEqual([]);
    }
  });

  it('imports.upload: success, wrong type, unknown format', async () => {
    const h = await createHarness();
    await seed(h);
    expect((await sendFile(h, 'a.csv', 'nom;projet\nA;b\n')).statusCode).toBe(201);
    expect(errorCode(await sendFile(h, 'a.txt', 'x'))).toBe('unsupported_file');
    expect(errorCode(await sendFile(h, 'a.xlsx', 'not a zip'))).toBe('invalid_zip');
    expect((await h.call('POST', '/imports', {})).statusCode).toBe(415);
  });
});
