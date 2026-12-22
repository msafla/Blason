import { describe, expect, it } from 'vitest';
import { toolCatalog } from '../../src/mcp/catalog';
import { ROUTES, type RouteDef } from '../../src/server/api/table';
import {
  BATCH,
  defaultMcpPolicy,
  OPERATION_NAMES,
  READ_OPERATIONS,
  WRITE_NAMES,
  WRITE_OPERATIONS,
  type WriteName,
} from '../../src/server/mcp/operations';
import type { CredentialDto, ProposalDto } from '../../src/shared/schemas';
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

const ALL_ON = {
  directory_enabled: true,
  credentials_enabled: true,
  rotation_enabled: true,
  alerts_enabled: true,
};
async function ready(): Promise<Harness> {
  const h = await createHarness();
  await seed(h);
  await h.ok('PUT', '/mcp-policy', ALL_ON);
  h.rt.mcpLimiter.check = () => undefined;
  return h;
}
async function data<T = Record<string, unknown>>(
  h: Harness,
  name: string,
  input: unknown = {},
): Promise<T> {
  const response = await h.dispatch(name, input);
  expect(response.statusCode, `${name}: ${response.body.slice(0, 500)}`).toBe(200);
  return (response.json() as { data: T }).data;
}
const approve = (h: Harness, id: string, body: object = {}) =>
  h.ok<ProposalDto>('POST', `/mcp-proposals/${id}/approve`, body);
const line = (operation: string, input: unknown) => ({ operation, input });

describe('A12: the AI has every business route, or a written reason', () => {
  it('names an operation or an exclusion for each route, and every operation has its route', () => {
    const used = new Set<string>();
    for (const [id, def] of Object.entries(ROUTES) as [string, RouteDef][]) {
      if ('excluded' in def.mcp) {
        expect(def.mcp.excluded.length, id).toBeGreaterThan(3);
        continue;
      }
      expect(def.mcp.operations.length, id).toBeGreaterThan(0);
      for (const name of def.mcp.operations) {
        expect(OPERATION_NAMES, id).toContain(name);
        used.add(name);
      }
    }
    expect(OPERATION_NAMES.filter((name) => name !== BATCH && !used.has(name))).toEqual([]);
  });

  it('gives the assistant the same list as the server', () => {
    const catalog = toolCatalog({ ...defaultMcpPolicy(), ...ALL_ON }).map((def) => def.name);
    expect(catalog.sort()).toEqual([...OPERATION_NAMES].sort());
  });

  it('never exposes approvals, permissions, accounts, tokens or backups', () => {
    expect(
      OPERATION_NAMES.filter((name) =>
        /approve|reject|token|backup|policy_mcp|user|login|connector/.test(name),
      ),
    ).toEqual(OPERATION_NAMES.filter((name) => name === 'list_connectors'));
  });
});

describe('reads', () => {
  it('answers every read operation', async () => {
    const h = await ready();
    const key = await createKey(h, {}, { expires_on: '2026-12-25' });
    const proposal = await data<ProposalDto>(h, 'create_team', { slug: 'ia', name: 'IA' });
    const inputs: Record<string, unknown> = {
      search: { query: 'site' },
      get_credential: { id: key.id },
      list_versions: { id: key.id },
      get_history: { id: key.id },
      get_proposal: { id: proposal.id },
      list_events: { after: 0 },
    };
    for (const name of Object.keys(READ_OPERATIONS)) {
      await data(h, name, inputs[name] ?? {});
      const bad = await h.dispatch(name, { ...((inputs[name] as object) ?? {}), inconnu: 1 });
      expect([name, bad.statusCode]).toEqual([name, 422]);
    }
  });

  it('stops when the permission is off', async () => {
    const h = await ready();
    await h.ok('PUT', '/mcp-policy', { read_enabled: false });
    expect(errorCode(await h.dispatch('list_teams'))).toBe('mcp_operation_disabled');
  });

  it('refuses a wrong token, and a browser', async () => {
    const h = await ready();
    const send = (headers: Record<string, string>) =>
      h.app.inject({
        method: 'POST',
        url: '/internal/mcp/dispatch',
        headers: { host: '127.0.0.1:4327', 'content-type': 'application/json', ...headers },
        payload: { operation: 'list_teams', input: {} },
      });
    expect((await send({})).statusCode).toBeGreaterThanOrEqual(401);
    expect((await send({ 'x-blason-mcp-token': 'x' })).statusCode).toBeGreaterThanOrEqual(401);
    expect(
      (await send({ 'x-blason-mcp-token': h.rt.mcpToken, origin: 'http://127.0.0.1:4327' }))
        .statusCode,
    ).toBe(403);
  });
});

/** An input that works for each write operation. */
const WRITES: Record<WriteName, (h: Harness) => Promise<unknown> | unknown> = {
  create_team: () => ({ slug: 'data', name: 'Data' }),
  update_team: () => ({ id: 'plateforme', name: 'Socle' }),
  create_person: () => ({ display_name: 'Chloé', email: 'chloe@example.org', team: 'plateforme' }),
  update_person: () => ({ id: 'alice@example.org', status: 'left' }),
  create_project: () => ({ slug: 'app', name: 'App', team: 'plateforme' }),
  update_project: () => ({ id: 'site-vitrine', name: 'Site' }),
  create_app: () => ({ slug: 'mon-app', label: 'Mon app' }),
  update_app: () => ({ id: 'github', default_lifetime_days: 90 }),
  create_credential: () => keyInput(),
  update_credential: async (h) => ({ id: (await createKey(h)).id, usage_note: 'x' }),
  set_permissions: async (h) => ({
    id: (await createKey(h)).id,
    permissions: [{ permission: 'all', level: 'admin' }],
  }),
  update_version: async (h) => ({
    id: (await createKey(h)).id,
    version_no: 1,
    expires_on: '2027-05-01',
  }),
  close_credential: async (h) => ({ id: (await createKey(h)).id, revoked_on: TODAY }),
  delete_credential: async (h) => ({ id: (await createKey(h)).id }),
  restore_credential: async (h) => {
    const { id } = await createKey(h);
    await h.ok('DELETE', `/credentials/${id}`);
    return { id };
  },
  rotate_credential: async (h) => ({
    id: (await createKey(h)).id,
    version: { issued_on: TODAY, expires_on: '2027-12-22' },
    previous: { action: 'revoked', revoked_on: TODAY },
  }),
  revoke_version: async (h) => ({ id: (await createKey(h)).id, version_no: 1, revoked_on: TODAY }),
  acknowledge_alert: async (h) => {
    await createKey(h, {}, { expires_on: '2026-12-25' });
    return { id: (await h.alerts())[0]?.id };
  },
  create_alert_policy: () => ({
    name: 'Courte',
    thresholds: [{ days: 2, severity: 'critical', notify: ['owner'] }],
  }),
  update_alert_policy: async (h) => ({
    id: (await h.items<{ id: string }>('/alert-policies'))[0]?.id,
    repeat_expired_days: 3,
  }),
  update_alert_settings: () => ({ alert_time: '08:00' }),
};

const TABLES = [
  'teams',
  'people',
  'projects',
  'apps',
  'credentials',
  'credential_versions',
  'credential_permissions',
  'alerts',
  'alert_policies',
  'alert_settings',
  'audit_events',
  'events',
];
const business = (h: Harness) =>
  JSON.stringify(TABLES.map((table) => h.rt.db.db.prepare(`SELECT * FROM ${table}`).all()));

describe('writes', () => {
  it.each(WRITE_NAMES)(
    '%s: proposes, changes nothing, then applies once approved',
    async (name) => {
      const h = await ready();
      const input = await WRITES[name](h);
      const before = business(h);
      const proposal = await data<ProposalDto>(h, name, input);
      expect(business(h)).toBe(before);
      expect(proposal).toMatchObject({ tool: name, state: 'pending' });
      expect(proposal.items[0]?.after).toBeTruthy();
      const done = await approve(h, proposal.id);
      expect(done).toMatchObject({ state: 'applied', items: [{ state: 'applied' }] });
      expect(business(h)).not.toBe(before);
      const trace = h.rt.db.db
        .prepare(
          "SELECT source, actor FROM audit_events WHERE entity_type <> 'mcp_proposal' ORDER BY rowid DESC",
        )
        .get();
      expect(trace).toMatchObject({ source: 'mcp' });
      expect(errorCode(await h.call('POST', `/mcp-proposals/${proposal.id}/approve`, {}))).toBe(
        'proposal_settled',
      );
    },
  );

  it.each(WRITE_NAMES)('%s: stops when its permission is off', async (name) => {
    const h = await ready();
    const input = await WRITES[name](h);
    await h.ok('PUT', '/mcp-policy', { [WRITE_OPERATIONS[name].permission]: false });
    expect(errorCode(await h.dispatch(name, input))).toBe('mcp_operation_disabled');
    expect(errorCode(await h.dispatch(BATCH, { summary: 'x', items: [line(name, input)] }))).toBe(
      'mcp_operation_disabled',
    );
  });

  it('shows the difference, not the whole object', async () => {
    const h = await ready();
    const key = await createKey(h);
    const proposal = await data<ProposalDto>(h, 'update_credential', {
      id: key.id,
      usage_note: 'Serveur 2',
    });
    expect(proposal.items[0]).toMatchObject({
      before: { usage_note: '' },
      after: { usage_note: 'Serveur 2' },
    });
    expect(proposal.items[0]?.after).not.toHaveProperty('name');
  });

  it('drops a line whose object moved since', async () => {
    const h = await ready();
    const key = await createKey(h);
    const proposal = await data<ProposalDto>(h, 'update_credential', {
      id: key.id,
      usage_note: 'IA',
    });
    await h.ok('PATCH', `/credentials/${key.id}`, { revision: 0, usage_note: 'Humain' });
    const done = await approve(h, proposal.id);
    expect(done).toMatchObject({ items: [{ state: 'stale' }] });
    expect((await h.ok<CredentialDto>('GET', `/credentials/${key.id}`)).usage_note).toBe('Humain');
  });

  it('expires, and does not pile up', async () => {
    const h = await ready();
    const first = await data<ProposalDto>(h, 'create_team', { slug: 'data', name: 'Data' });
    expect((await data<ProposalDto>(h, 'create_team', { slug: 'data', name: 'Data' })).id).toBe(
      first.id,
    );
    h.clock.advance(31 * 86_400_000);
    expect(errorCode(await h.call('POST', `/mcp-proposals/${first.id}/approve`, {}))).toBe(
      'proposal_expired',
    );
    for (let i = 0; ; i += 1) {
      const response = await h.dispatch('create_team', { slug: `t${i}`, name: 'T' });
      if (response.statusCode === 200) continue;
      expect([i, errorCode(response)]).toEqual([20, 'proposal_quota_exceeded']);
      break;
    }
  });
});

describe('batches', () => {
  const keys = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      line('create_credential', keyInput({ name: `Clé ${index}`, usage_note: 'note '.repeat(60) })),
    );

  it('A30: 50 complete records pass and survive a restart; 51 are refused', async () => {
    const h = await ready();
    const tooMany = await h.dispatch(BATCH, { summary: 'Trop', items: keys(51) });
    expect([tooMany.statusCode, errorCode(tooMany)]).toEqual([422, 'batch_too_large']);
    const { id } = await data<ProposalDto>(h, BATCH, { summary: 'Inventaire', items: keys(50) });
    await h.close();
    const again = await createHarness({ dataDir: h.dataDir });
    const done = await approve(again, id);
    expect(done.items.filter((item) => item.state === 'applied')).toHaveLength(50);
    expect((await again.ok<{ total: number }>('GET', '/credentials')).total).toBe(50);
  });

  it('A13: a failure at any line applies none of them', async () => {
    const h = await ready();
    const { id } = await data<ProposalDto>(h, BATCH, { summary: 'Lot', items: keys(50) });
    const { approveProposal } = await import('../../src/server/mcp/proposals');
    for (const at of [1, 25, 50]) {
      const before = business(h);
      expect(() =>
        approveProposal(h.rt, id, undefined, {
          afterItem: (no) => {
            if (no === at) throw new Error('power cut');
          },
        }),
      ).toThrow('power cut');
      expect(business(h)).toBe(before);
    }
    const chosen = Array.from({ length: 30 }, (_, index) => index * 1 + 1);
    const done = await approve(h, id, { items: chosen });
    expect(done.items.map((item) => item.state)).toEqual([
      ...Array(30).fill('applied'),
      ...Array(20).fill('rejected'),
    ]);
    expect((await h.ok<{ total: number }>('GET', '/credentials')).total).toBe(30);
  });

  it('chains lines, and refusing one drops those that need it', async () => {
    const h = await ready();
    const items = [
      line('create_team', { slug: 'data', name: 'Data' }),
      line('create_project', { slug: 'lac', name: 'Lac', team: 'data' }),
      line('create_credential', keyInput({ project: 'lac', team: 'data' })),
      line('create_team', { slug: 'autre', name: 'Autre' }),
    ];
    const proposal = await data<ProposalDto>(h, BATCH, { summary: 'Chaîne', items });
    expect(proposal.items[2]?.depends_on).toEqual(expect.arrayContaining([1, 2]));
    const partial = await approve(h, proposal.id, { items: [2, 3, 4] });
    expect(partial.items.map((item) => item.state)).toEqual([
      'rejected',
      'rejected',
      'rejected',
      'applied',
    ]);
    const all = await data<ProposalDto>(h, BATCH, {
      summary: 'Chaîne 2',
      items: items.slice(0, 3),
    });
    expect((await approve(h, all.id)).items.map((item) => item.state)).toEqual([
      'applied',
      'applied',
      'applied',
    ]);
  });

  it('names the line at fault and proposes nothing', async () => {
    const h = await ready();
    const response = await h.dispatch(BATCH, {
      summary: 'x',
      items: [
        line('create_team', { slug: 'ok', name: 'Ok' }),
        line('create_project', { slug: 'p', name: 'P', team: 'inconnue' }),
      ],
    });
    expect(response.statusCode).toBe(422);
    expect(response.body).toContain('2');
    expect(
      Object.keys((response.json() as { error: { fields: object } }).error.fields)[0],
    ).toContain('items.2');
    expect(await h.items('/mcp-proposals')).toEqual([]);
  });

  it('A11: nothing in a batch approves a proposal', async () => {
    const h = await ready();
    const { id } = await data<ProposalDto>(h, 'create_team', { slug: 'data', name: 'Data' });
    for (const name of [
      'approve_proposal',
      'reject_proposal',
      BATCH,
      'proposals.approve',
      'constructor',
      '__proto__',
    ]) {
      const alone = await h.dispatch(name === BATCH ? 'approve' : name, { id });
      expect(alone.statusCode).toBeGreaterThanOrEqual(400);
      const batch = await h.dispatch(BATCH, { summary: 'x', items: [line(name, { id })] });
      expect(errorCode(batch)).toBe('unknown_operation');
    }
    for (const as of [{ token: h.token('admin') }, { token: h.token('write') }]) {
      const response = await h.call('POST', `/mcp-proposals/${id}/approve`, {}, as);
      expect([response.statusCode, errorCode(response)]).toEqual([403, 'session_required']);
    }
    const internal = await h.app.inject({
      method: 'POST',
      url: `/api/v1/mcp-proposals/${id}/approve`,
      headers: {
        host: '127.0.0.1:4327',
        'content-type': 'application/json',
        'x-blason-mcp-token': h.rt.mcpToken,
      },
      payload: {},
    });
    expect(internal.statusCode).toBeGreaterThanOrEqual(401);
    expect((await h.ok<ProposalDto>('GET', `/mcp-proposals/${id}`)).state).toBe('pending');
  });
});

it('an approved write raises and sends the alerts it causes', async () => {
  const h = await ready();
  await connector(h);
  const { id } = await data<ProposalDto>(
    h,
    'create_credential',
    keyInput({}, { expires_on: '2026-12-25' }),
  );
  await h.flush();
  expect(h.slack.calls).toEqual([]);
  await approve(h, id);
  await h.flush();
  expect(h.slack.delivered).toHaveLength(3);
});
