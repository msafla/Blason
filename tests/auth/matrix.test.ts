import { describe, expect, it } from 'vitest';
import { patternOf, ROUTES, type RouteDef } from '../../src/server/api/table';
import {
  type Level,
  levelRank,
  minLevel,
  ROLE_LEVEL,
  ROLES,
  type Role,
} from '../../src/server/auth/config';
import { TOKEN_SCOPES, type TokenScope } from '../../src/server/auth/store';
import { type As, createHarness, errorCode, type Mode } from '../helpers/harness';

/**
 * Every route × every mode × every role × every token scope, generated from the
 * route table. Requests carry no useful body: what matters is whether the
 * rights stop them (401, 403) or let them reach the validation of their input.
 */

const routes = Object.entries(ROUTES) as [string, RouteDef][];
const ID = '8a4d2c7b-3f3e-4c58-8a53-5b0e6d1f7c22';
const SCOPE: Record<TokenScope, Level> = {
  read: 'read',
  notify: 'acknowledge',
  write: 'write',
  admin: 'admin',
};
/** Codes sent by the rights checks, as opposed to business refusals. */
const RIGHTS = [
  'authentication_required',
  'invalid_token',
  'session_required',
  'insufficient_role',
];

const url = (def: RouteDef) => patternOf(def).replace(':id', ID).replace(':no', '1');

function expected(def: RouteDef, level: Level | null, viaToken: boolean): string | null {
  if (def.level === 'public') return null;
  if (level === null) return 'authentication_required';
  if (def.session && viaToken) return 'session_required';
  return levelRank(level) < levelRank(def.level) ? 'insufficient_role' : null;
}

const MODES: Mode[] = ['code', 'team', 'open'];

describe.each(MODES)('A28: rights in %s mode', (mode) => {
  it('gives the same answer as the route table, for everyone', async () => {
    const h = await createHarness({ mode });
    const callers: { name: string; as: () => As; level: Level | null; token: boolean }[] = [];
    if (mode === 'open') {
      callers.push({ name: 'nobody', as: () => 'anonymous', level: 'admin', token: false });
    } else {
      callers.push({ name: 'nobody', as: () => 'anonymous', level: null, token: false });
      const roles: Role[] = mode === 'code' ? ['admin'] : [...ROLES];
      for (const role of roles) {
        callers.push({
          name: `session ${role}`,
          // Signing out and changing the code end the session: open one per call.
          as: () => ({ cookie: `blason_session=${newSession(role)}` }),
          level: ROLE_LEVEL[role],
          token: false,
        });
        for (const scope of TOKEN_SCOPES) {
          const token = h.token(scope, role);
          callers.push({
            name: `token ${scope} of ${role}`,
            as: () => ({ token }),
            level: minLevel(ROLE_LEVEL[role], SCOPE[scope]),
            token: true,
          });
        }
      }
    }
    function newSession(role: Role): string {
      const known = h.session(role).split('=')[1] as string;
      const user = h.store?.resolveSession(known, new Date(), 3_600_000)?.user;
      return h.store?.createSession(user?.id ?? '', new Date(), 3_600_000) ?? '';
    }

    const wrong: string[] = [];
    for (const [id, def] of routes) {
      // Its success rewrites the file that holds the sessions of this test.
      const body = def.method === 'GET' ? undefined : { champ_inconnu: 1 };
      for (const caller of callers) {
        const response = await h.call(def.method, url(def), body, caller.as());
        const code = response.statusCode >= 400 ? (errorCode(response) ?? '') : '';
        const refusal = RIGHTS.includes(code) ? code : null;
        const want = expected(def, caller.level, caller.token);
        if (
          refusal !== want ||
          (want === 'authentication_required' && response.statusCode !== 401)
        ) {
          wrong.push(
            `${id}, ${caller.name}: ${response.statusCode} ${code}, expected ${want ?? 'access'}`,
          );
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe('A26: code mode', () => {
  it('answers 401 on every private route without a session, even with the right Origin', async () => {
    const h = await createHarness();
    const open: string[] = [];
    for (const [id, def] of routes) {
      const response = await h.call(def.method, url(def), {}, 'anonymous');
      if (def.level !== 'public') expect(response.statusCode, id).toBe(401);
      else open.push(id);
    }
    expect(open.sort()).toEqual([
      'auth.code.login',
      'auth.code.setup',
      'auth.config',
      'auth.ldap.login',
      'auth.oidc.callback',
      'auth.oidc.start',
      'health',
    ]);
    // Addresses that do not exist say nothing either.
    expect((await h.call('GET', '/nowhere', undefined, 'anonymous')).statusCode).toBe(401);
  });
});

describe('A11, A27: what no token may do', () => {
  it('refuses an admin token on approvals, tokens, accounts and MCP permissions', async () => {
    const h = await createHarness();
    const token = h.token('admin');
    for (const [method, path, body] of [
      ['POST', `/mcp-proposals/${ID}/approve`, {}],
      ['POST', `/mcp-proposals/${ID}/reject`, {}],
      ['POST', '/auth/tokens', { name: 'x', scope: 'read' }],
      ['PUT', '/mcp-policy', { rotation_enabled: true }],
      ['GET', '/auth/users', undefined],
      ['POST', '/auth/code/change', { code: 'x', new_code: 'y' }],
    ] as const) {
      const response = await h.call(method, path, body, { token });
      expect([path, response.statusCode, errorCode(response)]).toEqual([
        path,
        403,
        'session_required',
      ]);
    }
  });
});
