import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterEach } from 'vitest';
import { buildApp } from '../../src/server/app';
import type { Role } from '../../src/server/auth/config';
import type { AuthServices } from '../../src/server/auth/plugin';
import { AuthStore, type TokenScope } from '../../src/server/auth/store';
import { ManualClock } from '../../src/server/clock';
import { loadConfig } from '../../src/server/config';
import { runWithPrivateContext } from '../../src/server/context';
import { openDatabase } from '../../src/server/db/database';
import { bootstrapRegistry } from '../../src/server/domain/bootstrap';
import { tick } from '../../src/server/engine/scheduler';
import { effectivePolicy } from '../../src/server/mcp/policy-store';
import { Ledger } from '../../src/server/notify/ledger';
import { Outbox } from '../../src/server/notify/outbox';
import { Runtime } from '../../src/server/runtime';
import { OperationGate } from '../../src/server/storage/operation-gate';
import { canonicalDataDir, ensurePrivateDir } from '../../src/server/storage/paths';
import { writeRuntimeFiles } from '../../src/server/storage/runtime-files';
import type { AlertDto, CredentialDto, DeliveryDto } from '../../src/shared/schemas';
import { FakeSlack } from './fake-slack';

export const HOST = '127.0.0.1:4327';
export const ORIGIN = 'http://127.0.0.1:4327';
/** 10:00 in Paris: the daily run of the day is due. */
export const NOW = '2026-12-22T09:00:00.000Z';
export const TODAY = '2026-12-22';
export const SLACK_TOKEN = 'fictional-bot-value';

const TEAM_ENV = {
  BLASON_AUTH_MODE: 'team',
  BLASON_AUTH_PROVIDERS: 'ldap',
  BLASON_LDAP_URL: 'ldap://directory.test',
  BLASON_LDAP_ALLOW_PLAINTEXT: '1',
  BLASON_LDAP_USER_BASE_DN: 'ou=people,dc=test',
  BLASON_LDAP_ADMIN_GROUPS: 'cn=admins,ou=groups,dc=test',
};

export type Mode = 'code' | 'team' | 'open';
export type Options = {
  mode?: Mode;
  now?: string;
  env?: Record<string, string>;
  auth?: Partial<AuthServices>;
  /** Reopens an existing data directory: a restart. */
  dataDir?: string;
};

export type As =
  | { role?: Role }
  | { token: string }
  | { cookie: string }
  /** Correct browser headers, but nobody signed in. */
  | 'anonymous';

export type Harness = Awaited<ReturnType<typeof createHarness>>;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

export async function createHarness(options: Options = {}) {
  const mode = options.mode ?? 'code';
  const raw = options.dataDir ?? mkdtempSync(join(tmpdir(), 'blason-'));
  if (!options.dataDir) cleanups.push(() => rmSync(raw, { recursive: true, force: true }));
  const dataDir = canonicalDataDir(raw);
  ensurePrivateDir(dataDir);
  const env = {
    BLASON_SECRET_SLACK: SLACK_TOKEN,
    ...(mode === 'team' ? TEAM_ENV : { BLASON_AUTH_MODE: mode }),
    ...options.env,
  };
  const config = loadConfig(env, { dataDir, webDistDir: '/nonexistent-blason-web' });
  const clock = new ManualClock(options.now ?? NOW);
  const slack = new FakeSlack();
  const ledger = Ledger.open(dataDir);
  const rt = new Runtime(
    config,
    clock,
    dataDir,
    new OperationGate(),
    openDatabase(join(dataDir, 'blason.sqlite')),
    ledger,
    slack.transport,
    env,
  );
  bootstrapRegistry(rt);
  rt.mcpToken = writeRuntimeFiles(dataDir, {
    origin: config.localOrigin,
    epoch: rt.engineEpoch,
    policy: effectivePolicy(rt),
  });
  const outbox = new Outbox(rt);
  const store = mode === 'open' ? null : (options.auth?.store ?? AuthStore.open(dataDir));
  const app: FastifyInstance = await buildApp({
    runtime: rt,
    outbox,
    auth: { store, password: null, oidc: null, ...options.auth },
  });
  await app.ready();

  let open = true;
  const close = async () => {
    if (!open) return;
    open = false;
    await app.close();
    store?.close();
    ledger.close();
    if (rt.db.db.open) rt.db.close();
  };
  cleanups.push(close);

  function userFor(role: Role) {
    if (!store) throw new Error('no sign-in in open mode');
    return store.upsertUser(
      mode === 'code'
        ? {
            subject: 'local:owner',
            provider: 'local',
            display_name: 'Utilisateur local',
            email: null,
            role: 'admin',
          }
        : {
            subject: `ldap:${role}`,
            provider: 'ldap',
            display_name: role,
            email: `${role}@example.org`,
            role,
          },
      new Date(),
    );
  }
  const sessions = new Map<Role, string>();
  function session(role: Role = 'admin'): string {
    const known = sessions.get(role);
    if (known) return known;
    const secret = (store as AuthStore).createSession(userFor(role).id, new Date(), 3_600_000);
    const cookie = `blason_session=${secret}`;
    sessions.set(role, cookie);
    return cookie;
  }
  function token(scope: TokenScope, role: Role = 'admin'): string {
    return (store as AuthStore).createToken(
      userFor(role).id,
      { name: `jeton ${scope}`, scope, expiresAt: new Date(Date.now() + 3_600_000) },
      new Date(),
    ).token;
  }

  function headersFor(as: As): Record<string, string> {
    if (typeof as === 'object' && 'token' in as) {
      return { host: HOST, authorization: `Bearer ${as.token}` };
    }
    const browser = { host: HOST, origin: ORIGIN, 'x-blason-request': '1' };
    if (as === 'anonymous' || mode === 'open') return browser;
    return { ...browser, cookie: 'cookie' in as ? as.cookie : session(as.role) };
  }

  function call(
    method: string,
    path: string,
    body?: unknown,
    as: As = {},
    extra: Record<string, string> = {},
  ): Promise<LightMyRequestResponse> {
    const root = ['/health', '/openapi.json', '/llms.txt', '/internal'].some((item) =>
      path.startsWith(item),
    );
    return app.inject({
      method: method as 'GET',
      url: root || path.startsWith('/api') ? path : `/api/v1${path}`,
      headers: {
        ...headersFor(as),
        ...(method === 'GET' || method === 'DELETE' ? {} : { 'content-type': 'application/json' }),
        ...extra,
      },
      ...(method === 'GET' || method === 'DELETE' ? {} : { payload: JSON.stringify(body ?? {}) }),
    });
  }

  /** Same as `call`, for calls that must succeed. */
  async function ok<T = Record<string, unknown>>(
    method: string,
    path: string,
    body?: unknown,
    as: As = {},
  ): Promise<T> {
    const response = await call(method, path, body, as);
    if (response.statusCode >= 300) {
      throw new Error(`${method} ${path}: ${response.statusCode} ${response.body}`);
    }
    return response.json() as T;
  }

  const items = async <T>(path: string): Promise<T[]> =>
    (await ok<{ items: T[] }>('GET', path)).items;

  /** Runs what the minute timer runs. */
  const runTick = () => rt.gate.runExclusive(() => tick(rt));

  /** Empties the queue, moving the clock past the rate limit instead of waiting. */
  async function flush(): Promise<void> {
    for (let turn = 0; turn < 500; turn += 1) {
      if (!(await outbox.flush())) return;
      clock.advance(1000);
    }
    throw new Error('the outbox never settles');
  }

  /** Moves to 10:00 Paris time of a civil day (summer or winter), then runs the day. */
  async function day(date: string, options: { flush?: boolean } = {}): Promise<void> {
    clock.set(`${date}T09:00:00.000Z`);
    await runTick();
    if (options.flush !== false) await flush();
  }

  return {
    app,
    rt,
    clock,
    slack,
    outbox,
    store,
    dataDir,
    session,
    token,
    call,
    ok,
    items,
    tick: runTick,
    flush,
    day,
    close,
    alerts: (query = '') => items<AlertDto>(`/alerts?page_size=100${query}`),
    deliveries: (query = '') => items<DeliveryDto>(`/deliveries?page_size=100${query}`),
    dispatch: (operation: string, input: unknown = {}) =>
      app.inject({
        method: 'POST',
        url: '/internal/mcp/dispatch',
        headers: {
          host: HOST,
          'content-type': 'application/json',
          'x-blason-mcp-token': rt.mcpToken,
        },
        payload: JSON.stringify({ operation, input }),
      }),
    asMcp: <T>(fn: () => T): T => runWithPrivateContext({ source: 'mcp' }, fn),
  };
}

export type Seeded = { team: string; owner: string; backup: string; project: string; app: string };

/** One team with its channel, two people, one project. GitHub exists from the first start. */
export async function seed(h: Harness): Promise<Seeded> {
  const team = await h.ok<{ id: string }>('POST', '/teams', {
    slug: 'plateforme',
    name: 'Plateforme',
    slack_channel_id: 'C0PLATEFORME',
  });
  const owner = await h.ok<{ id: string }>('POST', '/people', {
    display_name: 'Alice Martin',
    email: 'alice@example.org',
    slack_user_id: 'U0ALICE01',
    team: 'plateforme',
  });
  const backup = await h.ok<{ id: string }>('POST', '/people', {
    display_name: 'Bruno Petit',
    email: 'bruno@example.org',
    slack_user_id: 'U0BRUNO01',
    team: 'plateforme',
  });
  const project = await h.ok<{ id: string }>('POST', '/projects', {
    slug: 'site-vitrine',
    name: 'Site vitrine',
    team: 'plateforme',
  });
  const [app] = await h.items<{ id: string }>('/apps?search=github');
  return {
    team: team.id,
    owner: owner.id,
    backup: backup.id,
    project: project.id,
    app: app?.id ?? '',
  };
}

export const connector = (h: Harness, extra: Record<string, unknown> = {}) =>
  h.ok<{ id: string; revision: number }>('POST', '/connectors', {
    name: 'Slack',
    enabled: true,
    ...extra,
  });

export function keyInput(
  extra: Record<string, unknown> = {},
  version: Record<string, unknown> = {},
) {
  return {
    name: 'Déploiement CI',
    project: 'site-vitrine',
    app: 'github',
    team: 'plateforme',
    owner: 'alice@example.org',
    backup_owner: 'bruno@example.org',
    kind: 'access_token',
    environment: 'production',
    permissions: [
      { permission: 'contents', level: 'write' },
      { permission: 'packages', level: 'read' },
    ],
    version: { issued_on: '2026-01-20', expires_on: '2027-01-20', ...version },
    ...extra,
  };
}

export const createKey = (
  h: Harness,
  extra: Record<string, unknown> = {},
  version: Record<string, unknown> = {},
) => h.ok<CredentialDto>('POST', '/credentials', keyInput(extra, version));

export const errorCode = (response: LightMyRequestResponse): string | undefined =>
  (response.json() as { error?: { code: string } }).error?.code;

/** Every file under a directory, for searches of leaked text. */
export function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

export const filesContaining = (dir: string, text: string): string[] =>
  filesUnder(dir).filter((path) => readFileSync(path).includes(text));

/** Reproducible random numbers: a failing seed can be replayed. */
export function random(seedValue: number): () => number {
  let state = seedValue >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
