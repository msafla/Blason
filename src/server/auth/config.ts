import { readFileSync } from 'node:fs';

export type Role = 'viewer' | 'editor' | 'admin';
export const ROLES: readonly Role[] = ['viewer', 'editor', 'admin'];

export type LdapConfig = {
  url: string;
  startTls: boolean;
  caFile: string | null;
  allowPlaintext: boolean;
  bindDn: string | null;
  bindPassword: string | null;
  userBaseDn: string;
  userFilter: string;
  groupBaseDn: string | null;
  nameAttribute: string;
  emailAttribute: string;
  roleGroups: Record<Role, string[]>;
  timeoutMs: number;
};

export type OidcConfig = {
  issuer: string;
  clientId: string;
  clientSecret: string;
  label: string;
  allowedDomains: string[];
  roleEmails: Record<Role, string[]>;
  defaultRole: Role | null;
  allowInsecureIssuer: boolean;
};

export type AuthMode = 'code' | 'team' | 'open';

export type AuthConfig = {
  /**
   * `code`: one person, local code (default). `team`: LDAP and/or OIDC.
   * `open`: no sign-in, loopback only, for trials.
   */
  mode: AuthMode;
  ldap: LdapConfig | null;
  oidc: OidcConfig | null;
  sessionTtlMs: number;
  sessionIdleMs: number;
};

/** Reads VAR, or the file named by VAR_FILE (Docker/Kubernetes secrets). */
export function secret(env: NodeJS.ProcessEnv, name: string): string | null {
  const file = env[`${name}_FILE`]?.trim();
  if (file) return readFileSync(file, 'utf8').trim();
  const value = env[name];
  return value === undefined || value === '' ? null : value;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = secret(env, name);
  if (!value) throw new Error(`${name} is required by the selected authentication provider`);
  return value;
}

function list(value: string | undefined, separator: RegExp): string[] {
  return (value ?? '')
    .split(separator)
    .map((item) => item.trim())
    .filter(Boolean);
}

function positive(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`);
  return value;
}

function role(value: string | undefined, name: string): Role | null {
  if (value === undefined || value === '' || value === 'none') return null;
  if ((ROLES as readonly string[]).includes(value)) return value as Role;
  throw new Error(`${name} must be one of none, viewer, editor, admin`);
}

function loadLdap(env: NodeJS.ProcessEnv): LdapConfig {
  const url = required(env, 'BLASON_LDAP_URL');
  if (!/^ldaps?:\/\//.test(url))
    throw new Error('BLASON_LDAP_URL must start with ldap:// or ldaps://');
  const startTls = env.BLASON_LDAP_STARTTLS === '1';
  const allowPlaintext = env.BLASON_LDAP_ALLOW_PLAINTEXT === '1';
  if (url.startsWith('ldap://') && !startTls && !allowPlaintext) {
    throw new Error(
      'BLASON_LDAP_URL uses ldap:// without StartTLS: passwords would cross the network in clear text. Use ldaps://, set BLASON_LDAP_STARTTLS=1, or (test only) BLASON_LDAP_ALLOW_PLAINTEXT=1',
    );
  }
  const groups = (name: string) => list(env[name], /;/);
  const roleGroups: Record<Role, string[]> = {
    admin: groups('BLASON_LDAP_ADMIN_GROUPS'),
    editor: groups('BLASON_LDAP_EDITOR_GROUPS'),
    viewer: groups('BLASON_LDAP_VIEWER_GROUPS'),
  };
  if (Object.values(roleGroups).every((entries) => entries.length === 0)) {
    throw new Error(
      'LDAP: set at least one of BLASON_LDAP_ADMIN_GROUPS, _EDITOR_GROUPS, _VIEWER_GROUPS',
    );
  }
  const userFilter =
    env.BLASON_LDAP_USER_FILTER?.trim() || '(&(objectClass=inetOrgPerson)(uid={username}))';
  if (!userFilter.includes('{username}')) {
    throw new Error('BLASON_LDAP_USER_FILTER must contain the {username} placeholder');
  }
  return {
    url,
    startTls,
    caFile: env.BLASON_LDAP_CA_FILE?.trim() || null,
    allowPlaintext,
    bindDn: env.BLASON_LDAP_BIND_DN?.trim() || null,
    bindPassword: secret(env, 'BLASON_LDAP_BIND_PASSWORD'),
    userBaseDn: required(env, 'BLASON_LDAP_USER_BASE_DN'),
    userFilter,
    groupBaseDn: env.BLASON_LDAP_GROUP_BASE_DN?.trim() || null,
    nameAttribute: env.BLASON_LDAP_NAME_ATTRIBUTE?.trim() || 'cn',
    emailAttribute: env.BLASON_LDAP_EMAIL_ATTRIBUTE?.trim() || 'mail',
    roleGroups,
    timeoutMs: positive(env, 'BLASON_LDAP_TIMEOUT_MS', 5000),
  };
}

function loadOidc(env: NodeJS.ProcessEnv): OidcConfig {
  const issuer = required(env, 'BLASON_OIDC_ISSUER').replace(/\/$/, '');
  const emails = (name: string) => list(env[name], /[,;\s]+/).map((email) => email.toLowerCase());
  const config: OidcConfig = {
    issuer,
    clientId: required(env, 'BLASON_OIDC_CLIENT_ID'),
    clientSecret: required(env, 'BLASON_OIDC_CLIENT_SECRET'),
    label:
      env.BLASON_OIDC_LABEL?.trim() ||
      (issuer === 'https://accounts.google.com' ? 'Google' : 'SSO'),
    allowedDomains: emails('BLASON_OIDC_ALLOWED_DOMAINS'),
    roleEmails: {
      admin: emails('BLASON_OIDC_ADMIN_EMAILS'),
      editor: emails('BLASON_OIDC_EDITOR_EMAILS'),
      viewer: emails('BLASON_OIDC_VIEWER_EMAILS'),
    },
    defaultRole: role(env.BLASON_OIDC_DEFAULT_ROLE, 'BLASON_OIDC_DEFAULT_ROLE'),
    allowInsecureIssuer: env.BLASON_OIDC_ALLOW_INSECURE_ISSUER === '1',
  };
  if (!config.allowInsecureIssuer && !issuer.startsWith('https://')) {
    throw new Error('BLASON_OIDC_ISSUER must use https://');
  }
  const anyEmail = Object.values(config.roleEmails).some((entries) => entries.length > 0);
  if (!anyEmail && !(config.defaultRole && config.allowedDomains.length > 0)) {
    throw new Error(
      'OIDC: list users in BLASON_OIDC_ADMIN_EMAILS / _EDITOR_EMAILS / _VIEWER_EMAILS, or set BLASON_OIDC_ALLOWED_DOMAINS with BLASON_OIDC_DEFAULT_ROLE',
    );
  }
  if (config.defaultRole && config.allowedDomains.length === 0) {
    throw new Error('BLASON_OIDC_DEFAULT_ROLE requires BLASON_OIDC_ALLOWED_DOMAINS');
  }
  return config;
}

export function loadAuthConfig(env: NodeJS.ProcessEnv): AuthConfig {
  const providers = list(env.BLASON_AUTH_PROVIDERS, /[,\s]+/).map((p) => p.toLowerCase());
  for (const provider of providers) {
    if (provider !== 'ldap' && provider !== 'oidc') {
      throw new Error(
        `unknown BLASON_AUTH_PROVIDERS entry ${JSON.stringify(provider)} (ldap, oidc)`,
      );
    }
  }
  const mode = (env.BLASON_AUTH_MODE?.trim() || 'code') as AuthMode;
  if (mode !== 'code' && mode !== 'team' && mode !== 'open') {
    throw new Error(`invalid BLASON_AUTH_MODE ${JSON.stringify(mode)} (code, team, open)`);
  }
  if (mode === 'team' && providers.length === 0) {
    throw new Error('BLASON_AUTH_MODE=team requires BLASON_AUTH_PROVIDERS (ldap, oidc)');
  }
  if (mode !== 'team' && providers.length > 0) {
    throw new Error('BLASON_AUTH_PROVIDERS requires BLASON_AUTH_MODE=team');
  }
  const sessionTtlMs = positive(env, 'BLASON_SESSION_TTL_HOURS', 12) * 3600_000;
  return {
    mode,
    ldap: providers.includes('ldap') ? loadLdap(env) : null,
    oidc: providers.includes('oidc') ? loadOidc(env) : null,
    sessionTtlMs,
    sessionIdleMs:
      positive(env, 'BLASON_SESSION_IDLE_MINUTES', mode === 'team' ? 120 : sessionTtlMs / 60_000) *
      60_000,
  };
}

/**
 * What a caller may do, as one ordered scale. `acknowledge` sits between
 * reading and writing: it is the ceiling of a `notify` token.
 */
export type Level = 'read' | 'acknowledge' | 'write' | 'admin';
const LEVELS: readonly Level[] = ['read', 'acknowledge', 'write', 'admin'];
export const levelRank = (level: Level): number => LEVELS.indexOf(level);
export const minLevel = (a: Level, b: Level): Level => (levelRank(a) <= levelRank(b) ? a : b);
export const ROLE_LEVEL: Record<Role, Level> = { viewer: 'read', editor: 'write', admin: 'admin' };

export function roleRank(value: Role): number {
  return ROLES.indexOf(value);
}
