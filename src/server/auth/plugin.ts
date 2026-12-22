import cookie from '@fastify/cookie';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { CODE_CONFIRM_TTL_MS } from '../../shared/limits';
import { route } from '../api/register';
import { findRoute } from '../api/table';
import type { Config } from '../config';
import { actorContext, privateContext } from '../context';
import { AppError } from '../http/errors';
import { type Level, levelRank, minLevel, ROLE_LEVEL, type Role } from './config';
import {
  type DirectoryUser,
  LdapAuthenticator,
  LoginRejected,
  type PasswordAuthenticator,
} from './ldap';
import { LocalCode } from './local-code';
import { OidcProvider } from './oidc';
import { AuthStore, type Provider, type TokenScope, type UserRecord } from './store';

export type Identity =
  | { kind: 'open'; role: 'admin'; level: Level; user: null }
  | {
      kind: 'session';
      role: Role;
      level: Level;
      user: UserRecord;
      secret: string;
      confirmedAt: string;
    }
  | { kind: 'token'; role: Role; level: Level; user: UserRecord; tokenName: string };

declare module 'fastify' {
  interface FastifyRequest {
    identity: Identity | null;
  }
}

export type AuthServices = {
  store: AuthStore | null;
  password: PasswordAuthenticator | null;
  oidc: OidcProvider | null;
};

const OPEN: Identity = { kind: 'open', role: 'admin', level: 'admin', user: null };

const SCOPE_LEVEL: Record<TokenScope, Level> = {
  read: 'read',
  notify: 'acknowledge',
  write: 'write',
  admin: 'admin',
};

const LOCAL_USER: DirectoryUser = {
  subject: 'local:owner',
  display_name: 'Utilisateur local',
  email: null,
  role: 'admin',
};

export function createAuthServices(config: Config, dataDir: string): AuthServices {
  if (config.auth.mode === 'open') return { store: null, password: null, oidc: null };
  return {
    store: AuthStore.open(dataDir),
    password: config.auth.ldap ? new LdapAuthenticator(config.auth.ldap) : null,
    oidc: config.auth.oidc
      ? new OidcProvider(config.auth.oidc, `${config.publicUrl}/api/v1/auth/oidc/callback`)
      : null,
  };
}

function pathOf(url: string): string {
  const index = url.indexOf('?');
  return index === -1 ? url : url.slice(0, index);
}

function actorLabel(identity: Identity): string {
  if (identity.kind === 'open') return 'local (sans connexion)';
  const { user } = identity;
  const base =
    user.provider === 'local' ? 'local' : `${user.display_name} <${user.email ?? user.subject}>`;
  return identity.kind === 'token' ? `${base} [jeton ${identity.tokenName}]` : base;
}

function bearer(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1] ?? null;
}

/** An AI proposal is approved by a person who typed the local code recently. */
export function requireRecentCode(request: FastifyRequest, config: Config, now: Date): void {
  if (config.auth.mode !== 'code') return;
  const identity = request.identity;
  if (
    identity?.kind !== 'session' ||
    Date.parse(identity.confirmedAt) + CODE_CONFIRM_TTL_MS <= now.getTime()
  ) {
    throw new AppError(403, 'code_required', 'Type the local code again to approve');
  }
}

/** Fixed-window counter of failed logins per client IP and per username. */
class LoginThrottle {
  private readonly failures = new Map<string, { count: number; resetAt: number }>();
  constructor(
    private readonly limit = 10,
    private readonly windowMs = 15 * 60_000,
  ) {}

  blocked(keys: string[], now: number): boolean {
    return keys.some((key) => {
      const entry = this.failures.get(key);
      return entry !== undefined && entry.resetAt > now && entry.count >= this.limit;
    });
  }

  fail(keys: string[], now: number): void {
    if (this.failures.size > 10_000) {
      for (const [key, entry] of this.failures) if (entry.resetAt <= now) this.failures.delete(key);
    }
    for (const key of keys) {
      const entry = this.failures.get(key);
      if (!entry || entry.resetAt <= now)
        this.failures.set(key, { count: 1, resetAt: now + this.windowMs });
      else entry.count += 1;
    }
  }
}

function publicUser(user: UserRecord) {
  return {
    id: user.id,
    display_name: user.display_name,
    email: user.email,
    provider: user.provider,
    role: user.role,
    disabled: user.disabled,
    created_at: user.created_at,
    last_login_at: user.last_login_at,
  };
}

export async function registerAuth(
  app: FastifyInstance,
  config: Config,
  services: AuthServices,
  now: () => Date,
): Promise<void> {
  await app.register(cookie);
  app.decorateRequest('identity', null);

  const { mode } = config.auth;
  const sessionCookie = config.secureCookies ? '__Host-blason_session' : 'blason_session';
  const oidcCookie = config.secureCookies ? '__Host-blason_oidc' : 'blason_oidc';
  const cookieBase = {
    path: '/',
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: config.secureCookies,
  };
  const throttle = new LoginThrottle();
  const localCode = mode === 'code' && services.store ? new LocalCode(services.store) : null;

  function resolveIdentity(request: FastifyRequest, reply: FastifyReply): Identity | null {
    const store = services.store as AuthStore;
    const at = now();
    if (request.headers.authorization !== undefined) {
      // A request that presents credentials uses only them, never the cookie.
      const token = bearer(request);
      const resolved = token ? store.resolveToken(token, at) : null;
      if (!resolved) {
        reply.header('WWW-Authenticate', 'Bearer realm="blason", error="invalid_token"');
        throw new AppError(401, 'invalid_token', 'Invalid, expired or revoked API token');
      }
      return {
        kind: 'token',
        user: resolved.user,
        role: resolved.user.role,
        level: minLevel(ROLE_LEVEL[resolved.user.role], SCOPE_LEVEL[resolved.token.scope]),
        tokenName: resolved.token.name,
      };
    }
    const secret = request.cookies[sessionCookie];
    const session = secret ? store.resolveSession(secret, at, config.auth.sessionIdleMs) : null;
    if (!secret || !session) return null;
    const { user, confirmedAt } = session;
    return {
      kind: 'session',
      user,
      role: user.role,
      level: ROLE_LEVEL[user.role],
      secret,
      confirmedAt,
    };
  }

  // --- Identity and rights ----------------------------------------------------
  app.addHook('onRequest', (request, reply, done) => {
    // In-process MCP dispatch: authorised by its own token and policy store.
    if (privateContext.getStore()) return done();
    const def = findRoute(request.method, request.routeOptions.url);
    // An unknown /api address asks for a sign-in too: it reveals nothing.
    const level = def?.level ?? (pathOf(request.url).startsWith('/api') ? 'read' : 'public');
    let identity: Identity | null;
    try {
      identity = mode === 'open' ? OPEN : resolveIdentity(request, reply);
      request.identity = identity;
      if (level !== 'public') {
        if (!identity) {
          reply.header('WWW-Authenticate', 'Bearer realm="blason"');
          throw new AppError(401, 'authentication_required', 'Sign in or send an API token');
        }
        if (def?.session && identity.kind === 'token') {
          throw new AppError(403, 'session_required', 'Do this from a signed-in browser session');
        }
        if (levelRank(identity.level) < levelRank(level)) {
          throw new AppError(403, 'insufficient_role', `This action requires the ${level} level`, {
            level: [`have ${identity.level}, need ${level}`],
          });
        }
      }
    } catch (error) {
      return done(error as Error);
    }
    actorContext.run({ label: identity ? actorLabel(identity) : 'anonymous' }, done);
  });

  // --- Discovery ----------------------------------------------------------------
  route(app, null, 'auth.config', () => ({
    mode,
    setup_required: localCode !== null && !localCode.isSet(),
    providers: [
      ...(config.auth.ldap ? [{ id: 'ldap', label: 'Annuaire LDAP', kind: 'password' }] : []),
      ...(config.auth.oidc
        ? [
            {
              id: 'oidc',
              label: config.auth.oidc.label,
              kind: 'redirect',
              start: '/api/v1/auth/oidc/start',
            },
          ]
        : []),
    ],
  }));

  route(app, null, 'auth.me', ({ request }) => {
    const identity = request.identity as Identity;
    return {
      mode,
      user: identity.user ? publicUser(identity.user) : null,
      role: identity.role,
      level: identity.level,
      via: identity.kind,
    };
  });

  function startSession(reply: FastifyReply, user: DirectoryUser, provider: Provider): UserRecord {
    const store = services.store as AuthStore;
    const at = now();
    const record = store.upsertUser({ ...user, provider }, at);
    if (record.disabled) throw new AppError(403, 'account_disabled', 'This account is disabled');
    store.purgeExpiredSessions(at);
    const secretValue = store.createSession(record.id, at, config.auth.sessionTtlMs);
    reply.setCookie(sessionCookie, secretValue, {
      ...cookieBase,
      maxAge: Math.floor(config.auth.sessionTtlMs / 1000),
    });
    return record;
  }

  // --- Local code -----------------------------------------------------------------
  function code(): LocalCode {
    if (!localCode) throw new AppError(404, 'provider_disabled', 'The local code is not enabled');
    return localCode;
  }

  route(app, null, 'auth.code.setup', async ({ body, reply }) => {
    await code().setup(body.code, now());
    const user = startSession(reply, LOCAL_USER, 'local');
    return { user: publicUser(user), role: user.role };
  });

  route(app, null, 'auth.code.login', async ({ body, reply }) => {
    await code().verify(body.code, now());
    const user = startSession(reply, LOCAL_USER, 'local');
    return { user: publicUser(user), role: user.role };
  });

  route(app, null, 'auth.code.confirm', async ({ body, request }) => {
    await code().verify(body.code, now());
    if (request.identity?.kind === 'session') {
      (services.store as AuthStore).confirmSession(request.identity.secret, now());
    }
    return { ok: true };
  });

  route(app, null, 'auth.code.change', async ({ body, reply }) => {
    await code().change(body.code, body.new_code, now());
    (services.store as AuthStore).deleteAllSessions();
    startSession(reply, LOCAL_USER, 'local');
    return { ok: true };
  });

  // --- LDAP -------------------------------------------------------------------------
  route(app, null, 'auth.ldap.login', async ({ body, request, reply }) => {
    if (!services.password) {
      throw new AppError(404, 'provider_disabled', 'LDAP login is not enabled');
    }
    const at = now().getTime();
    const keys = [`ip:${request.ip}`, `user:${body.username.toLowerCase()}`];
    if (throttle.blocked(keys, at)) {
      throw new AppError(429, 'login_rate_limited', 'Too many failed logins, try again later');
    }
    try {
      const user = await services.password.authenticate(body.username, body.password);
      const record = startSession(reply, user, 'ldap');
      return { user: publicUser(record), role: record.role };
    } catch (cause) {
      if (!(cause instanceof LoginRejected)) throw cause;
      if (cause.reason === 'directory_unavailable') {
        throw new AppError(503, 'directory_unavailable', 'The directory is unavailable');
      }
      throttle.fail(keys, at);
      if (cause.reason === 'no_role') {
        throw new AppError(403, 'no_role', 'Your account has no BLASON role');
      }
      throw new AppError(401, 'invalid_credentials', 'Invalid username or password');
    }
  });

  // --- OIDC (Google, Keycloak, Entra ID…) ------------------------------------------
  function oidc(): OidcProvider {
    if (!services.oidc) throw new AppError(404, 'provider_disabled', 'OIDC login is not enabled');
    return services.oidc;
  }

  route(app, null, 'auth.oidc.start', async ({ reply }) => {
    const { url, transactionId } = await oidc().start(now().getTime());
    reply.setCookie(oidcCookie, transactionId, { ...cookieBase, maxAge: 600 });
    return reply.redirect(url, 302);
  });

  route(app, null, 'auth.oidc.callback', async ({ request, reply }) => {
    const provider = oidc();
    const transactionId = request.cookies[oidcCookie];
    reply.clearCookie(oidcCookie, { path: '/' });
    const callbackUrl = new URL(request.originalUrl, config.publicUrl);
    try {
      const user = await provider.finish(transactionId, callbackUrl, now().getTime());
      startSession(reply, user, 'oidc');
      return reply.redirect('/', 302);
    } catch (cause) {
      const reason =
        cause instanceof LoginRejected
          ? cause.reason
          : cause instanceof AppError
            ? cause.code
            : 'login_failed';
      return reply.redirect(`/?login_error=${encodeURIComponent(reason)}`, 302);
    }
  });

  route(app, null, 'auth.logout', ({ request, reply }) => {
    if (request.identity?.kind === 'session') {
      (services.store as AuthStore).deleteSession(request.identity.secret);
    }
    reply.clearCookie(sessionCookie, { path: '/' });
    return { ok: true };
  });

  // --- API tokens and accounts --------------------------------------------------------
  function account(request: FastifyRequest): { store: AuthStore; user: UserRecord } {
    if (!services.store || request.identity?.kind !== 'session') {
      throw new AppError(409, 'auth_disabled', 'This needs a sign-in mode: code or team');
    }
    return { store: services.store, user: request.identity.user };
  }

  route(app, null, 'auth.tokens.list', ({ request, query }) => {
    const { store, user } = account(request);
    const everyone = query.all === '1' && user.role === 'admin';
    return { items: store.listTokens(everyone ? null : user.id) };
  });

  route(app, null, 'auth.tokens.create', ({ request, body }) => {
    const { store, user } = account(request);
    if (levelRank(SCOPE_LEVEL[body.scope]) > levelRank(ROLE_LEVEL[user.role])) {
      throw new AppError(
        403,
        'scope_exceeds_role',
        `Your ${user.role} role cannot grant the ${body.scope} scope`,
      );
    }
    const at = now();
    const created = store.createToken(
      user.id,
      {
        name: body.name,
        scope: body.scope,
        expiresAt: new Date(at.getTime() + body.expires_in_days * 86_400_000),
      },
      at,
    );
    // The secret is shown once; only its SHA-256 is stored.
    return { ...created.record, token: created.token };
  });

  route(app, null, 'auth.tokens.revoke', ({ request, params }) => {
    const { store, user } = account(request);
    const token = store.tokenById(params.id);
    if (!token || (token.user_id !== user.id && user.role !== 'admin')) {
      throw new AppError(404, 'not_found', 'Token not found');
    }
    store.revokeToken(token.id, now());
    return store.tokenById(token.id);
  });

  route(app, null, 'auth.users.list', ({ request }) => ({
    items: account(request).store.listUsers().map(publicUser),
  }));

  route(app, null, 'auth.users.patch', ({ request, params, body }) => {
    const { store, user } = account(request);
    if (user.id === params.id && body.disabled) {
      throw new AppError(409, 'cannot_disable_self', 'You cannot disable your own account');
    }
    const changed = store.setUserDisabled(params.id, body.disabled);
    if (!changed) throw new AppError(404, 'not_found', 'User not found');
    return publicUser(changed);
  });
}
