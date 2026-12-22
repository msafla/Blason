import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { BODY_LIMIT_BYTES } from '../shared/limits';
import { type AuthConfig, loadAuthConfig } from './auth/config';

export type AppMode = 'production' | 'development' | 'demo';

export type Config = {
  mode: AppMode;
  isDev: boolean;
  host: string;
  listenHost: string;
  port: number;
  canonicalOrigin: string;
  devOrigin: string;
  allowedOrigins: string[];
  allowedHosts: string[];
  dataDir: string;
  webDistDir: string;
  bodyLimitBytes: number;
  /** Public base URL (scheme, host, port) the browser uses; defaults to the loopback origin. */
  publicUrl: string;
  /** Loopback origin used by local clients (MCP adapter, healthcheck). */
  localOrigin: string;
  /** Honour X-Forwarded-* from a reverse proxy (client IP for rate limits). */
  trustProxy: boolean;
  /** Secure cookies: true when the public URL is HTTPS. */
  secureCookies: boolean;
  auth: AuthConfig;
  /** First-start values; afterwards the settings live in the database. */
  timezone: string;
  alertTime: string;
};

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function isLoopbackUrl(url: URL): boolean {
  return LOOPBACK_HOSTS.has(url.hostname);
}

/**
 * Parses BLASON_PUBLIC_URL and refuses unsafe exposures: a non-loopback
 * URL must be HTTPS and must have authentication enabled.
 */
export function resolvePublicUrl(env: NodeJS.ProcessEnv, auth: AuthConfig): URL {
  const raw = env.BLASON_PUBLIC_URL?.trim();
  if (!raw) return new URL('http://127.0.0.1:4327');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`invalid BLASON_PUBLIC_URL ${JSON.stringify(raw)}`);
  }
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error('BLASON_PUBLIC_URL must be an origin only (scheme, host, optional port)');
  }
  if (!isLoopbackUrl(url)) {
    if (url.protocol !== 'https:') {
      throw new Error('BLASON_PUBLIC_URL must use https:// when it is not a loopback address');
    }
    if (auth.mode === 'open') {
      throw new Error(
        'refusing to expose BLASON without authentication: BLASON_AUTH_MODE=open only works with a loopback BLASON_PUBLIC_URL',
      );
    }
  }
  return url;
}

export function defaultDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.BLASON_DATA_DIR;
  if (override && override.trim() !== '') return override;

  switch (platform()) {
    case 'win32': {
      const localAppData = env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
      return join(localAppData, 'Blason');
    }
    case 'darwin':
      return join(homedir(), 'Library', 'Application Support', 'Blason');
    default: {
      const xdg = env.XDG_DATA_HOME;
      const base = xdg && xdg.trim() !== '' ? xdg : join(homedir(), '.local', 'share');
      return join(base, 'blason');
    }
  }
}

const ACCEPTED_LISTEN_HOSTS = ['127.0.0.1', '0.0.0.0'] as const;

/**
 * Bind address for the HTTP listener. Distinct from `host`, which stays the
 * canonical 127.0.0.1 used for Origin/Host checks: in a container the socket
 * must bind 0.0.0.0 for the published port to be reachable, while the browser
 * still reaches the app via http://127.0.0.1:4327.
 */
export function resolveListenHost(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.BLASON_LISTEN_HOST;
  if (raw === undefined) return '127.0.0.1';
  if ((ACCEPTED_LISTEN_HOSTS as readonly string[]).includes(raw)) return raw;
  throw new Error(
    `invalid BLASON_LISTEN_HOST ${JSON.stringify(raw)}: only ${ACCEPTED_LISTEN_HOSTS.join(' and ')} are accepted`,
  );
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  overrides: Partial<Config> = {},
): Config {
  const mode: AppMode =
    env.BLASON_DEMO === '1'
      ? 'demo'
      : env.NODE_ENV === 'development' || env.BLASON_DEV === '1'
        ? 'development'
        : 'production';

  const host = '127.0.0.1';
  const port = 4327;
  const auth = loadAuthConfig(env);
  const publicUrl = resolvePublicUrl(env, auth);
  const localOrigin = `http://${host}:${port}`;
  const canonicalOrigin = publicUrl.origin;
  const devOrigin = 'http://127.0.0.1:5173';
  // The loopback origin stays allowed: healthcheck, MCP adapter and local use.
  const origins = [...new Set([canonicalOrigin, localOrigin])];
  const hosts = [...new Set([publicUrl.host, `${host}:${port}`])];

  return {
    mode,
    isDev: mode === 'development' || mode === 'demo',
    host,
    listenHost: resolveListenHost(env),
    port,
    canonicalOrigin,
    localOrigin,
    devOrigin,
    allowedOrigins: mode === 'development' ? [...origins, devOrigin] : origins,
    allowedHosts: hosts,
    dataDir: defaultDataDir(env),
    webDistDir: join(process.cwd(), 'dist', 'web'),
    bodyLimitBytes: BODY_LIMIT_BYTES,
    timezone: env.BLASON_TIMEZONE?.trim() || 'Europe/Paris',
    alertTime: env.BLASON_ALERT_TIME?.trim() || '09:00',
    publicUrl: canonicalOrigin,
    trustProxy: env.BLASON_TRUST_PROXY === '1',
    secureCookies: publicUrl.protocol === 'https:',
    auth,
    ...overrides,
  };
}
