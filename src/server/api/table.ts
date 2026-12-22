import { z } from 'zod';
import * as S from '../../shared/schemas';
import type { Level } from '../auth/config';
import { TOKEN_SCOPES, type TokenScope } from '../auth/store';

/**
 * Every route of BLASON, once. The authentication hook, the OpenAPI document,
 * the access matrix test and the MCP coverage test all read this table, so a
 * route that is missing here cannot be registered.
 */
export type RouteDef = {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Path after `/api/v1`, or the full path when `root` is set. */
  path: string;
  root?: true;
  tag: string;
  summary: string;
  /** Lowest level that may call it; `public` answers without session nor token. */
  level: Level | 'public';
  /** A person in a signed-in browser session: refused to every API token. */
  session?: true;
  params?: z.ZodType;
  query?: z.ZodObject;
  body?: z.ZodType;
  /** zod schema of the JSON answer, or a media type. */
  response: z.ZodType | string;
  status?: 200 | 201 | 204 | 302;
  idempotent?: true;
  multipart?: true;
  /** Reads that run no matter what the gate says, or handlers that manage it themselves. */
  ungated?: true;
  mcp: { operations: string[] } | { excluded: string };
};

const id = S.IdParamsSchema;
const version = z
  .object({ id: z.uuid(), no: z.coerce.number().int().min(1).max(1_000_000) })
  .strict();
const page = z.object(S.PageQueryFields).strict();
const listQuery = z
  .object({ ...S.PageQueryFields, search: S.optionalText(200).optional() })
  .strict();
const Ok = z.object({ ok: z.boolean() });
const Json = z.record(z.string(), z.unknown());

const ops = (...operations: string[]) => ({ operations });
const ADMIN = { excluded: 'administration of the instance, kept to the interface' };
const SESSION = { excluded: 'human decision or account management, kept to the interface' };
const LOGIN = { excluded: 'sign-in' };
const META = { excluded: 'describes the API itself' };
const FILE = { excluded: 'file import, kept to the interface' };

export const UserDtoSchema = z.object({
  id: z.string(),
  display_name: z.string(),
  email: z.string().nullable(),
  provider: z.enum(['local', 'ldap', 'oidc']),
  role: z.enum(['viewer', 'editor', 'admin']),
  disabled: z.boolean(),
  created_at: z.string(),
  last_login_at: z.string().nullable(),
});
const TokenDtoSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  name: z.string(),
  prefix: z.string(),
  scope: z.enum(TOKEN_SCOPES as [TokenScope, ...TokenScope[]]),
  created_at: z.string(),
  expires_at: z.string(),
  last_used_at: z.string().nullable(),
  revoked_at: z.string().nullable(),
});
export const CodeSchema = z.object({ code: z.string().min(1).max(256) }).strict();
export const CodeChangeSchema = z
  .object({ code: z.string().min(1).max(256), new_code: z.string().min(1).max(256) })
  .strict();
export const LoginSchema = z
  .object({ username: z.string().min(1).max(256), password: z.string().min(1).max(1024) })
  .strict();
export const TokenCreateSchema = z
  .object({
    name: S.requiredText(100),
    scope: z.enum(TOKEN_SCOPES as [TokenScope, ...TokenScope[]]),
    expires_in_days: z.number().int().min(1).max(365).default(90),
  })
  .strict();
export const UserPatchSchema = z.object({ disabled: z.boolean() }).strict();

const AuthConfigSchema = z.object({
  mode: z.enum(['code', 'team', 'open']),
  setup_required: z.boolean(),
  providers: z.array(
    z.object({
      id: z.enum(['ldap', 'oidc']),
      label: z.string(),
      kind: z.enum(['password', 'redirect']),
      start: z.string().optional(),
    }),
  ),
});
const MeSchema = z.object({
  mode: z.enum(['code', 'team', 'open']),
  user: UserDtoSchema.nullable(),
  role: z.enum(['viewer', 'editor', 'admin']),
  level: z.enum(['read', 'acknowledge', 'write', 'admin']),
  via: z.enum(['open', 'session', 'token']),
});
const Signed = z.object({ user: UserDtoSchema, role: z.string() });

const credentialQuery = z
  .object({
    ...S.PageQueryFields,
    ...S.CredentialFilterFields,
    sort: z.enum(S.CREDENTIAL_SORTS).default('due_on'),
  })
  .strict();

export const ROUTES = {
  // --- Service -----------------------------------------------------------------
  health: {
    method: 'GET',
    path: '/health',
    root: true,
    tag: 'Service',
    summary: 'Liveness, schema version, last daily run and failed deliveries',
    level: 'public',
    response: z.object({
      status: z.enum(['ok', 'degraded', 'maintenance']),
      schema_version: z.number(),
      last_tick_on: z.string().nullable(),
      dead_deliveries: z.number(),
      diagnostics: z.enum(['ok', 'warning', 'failed']).nullable(),
    }),
    ungated: true,
    mcp: META,
  },
  'openapi.root': {
    method: 'GET',
    path: '/openapi.json',
    root: true,
    tag: 'Service',
    summary: 'OpenAPI 3.1 contract',
    level: 'read',
    response: Json,
    ungated: true,
    mcp: META,
  },
  openapi: {
    method: 'GET',
    path: '/openapi.json',
    tag: 'Service',
    summary: 'OpenAPI 3.1 contract',
    level: 'read',
    response: Json,
    ungated: true,
    mcp: META,
  },
  'llms.txt': {
    method: 'GET',
    path: '/llms.txt',
    root: true,
    tag: 'Service',
    summary: 'Short guide for agents without MCP',
    level: 'read',
    response: 'text/plain',
    ungated: true,
    mcp: META,
  },

  // --- Sign-in -------------------------------------------------------------------
  'auth.config': {
    method: 'GET',
    path: '/auth/config',
    tag: 'Connexion',
    summary: 'Sign-in mode and providers',
    level: 'public',
    response: AuthConfigSchema,
    mcp: LOGIN,
  },
  'auth.code.setup': {
    method: 'POST',
    path: '/auth/code/setup',
    tag: 'Connexion',
    summary: 'Choose the local code, once, at first start',
    level: 'public',
    body: CodeSchema,
    response: Signed,
    mcp: LOGIN,
  },
  'auth.code.login': {
    method: 'POST',
    path: '/auth/code/login',
    tag: 'Connexion',
    summary: 'Open a session with the local code',
    level: 'public',
    body: CodeSchema,
    response: Signed,
    mcp: LOGIN,
  },
  'auth.code.confirm': {
    method: 'POST',
    path: '/auth/code/confirm',
    tag: 'Connexion',
    summary: 'Type the code again before a sensitive decision',
    level: 'read',
    session: true,
    body: CodeSchema,
    response: Ok,
    mcp: LOGIN,
  },
  'auth.code.change': {
    method: 'POST',
    path: '/auth/code/change',
    tag: 'Connexion',
    summary: 'Change the local code and close the other sessions',
    level: 'admin',
    session: true,
    body: CodeChangeSchema,
    response: Ok,
    mcp: LOGIN,
  },
  'auth.ldap.login': {
    method: 'POST',
    path: '/auth/ldap/login',
    tag: 'Connexion',
    summary: 'Open a session with a directory account',
    level: 'public',
    body: LoginSchema,
    response: Signed,
    mcp: LOGIN,
  },
  'auth.oidc.start': {
    method: 'GET',
    path: '/auth/oidc/start',
    tag: 'Connexion',
    summary: 'Redirect to the identity provider',
    level: 'public',
    response: 'text/html',
    status: 302,
    mcp: LOGIN,
  },
  'auth.oidc.callback': {
    method: 'GET',
    path: '/auth/oidc/callback',
    tag: 'Connexion',
    summary: 'Return from the identity provider',
    level: 'public',
    response: 'text/html',
    status: 302,
    mcp: LOGIN,
  },
  'auth.me': {
    method: 'GET',
    path: '/auth/me',
    tag: 'Connexion',
    summary: 'Current identity',
    level: 'read',
    response: MeSchema,
    mcp: LOGIN,
  },
  'auth.logout': {
    method: 'POST',
    path: '/auth/logout',
    tag: 'Connexion',
    summary: 'Close the session',
    level: 'read',
    session: true,
    response: Ok,
    mcp: LOGIN,
  },
  'auth.tokens.list': {
    method: 'GET',
    path: '/auth/tokens',
    tag: 'Connexion',
    summary: 'API tokens (never their value)',
    level: 'read',
    session: true,
    query: z.object({ all: z.enum(['1']).optional() }).strict(),
    response: z.object({ items: z.array(TokenDtoSchema.extend({ user_name: z.string() })) }),
    mcp: SESSION,
  },
  'auth.tokens.create': {
    method: 'POST',
    path: '/auth/tokens',
    tag: 'Connexion',
    summary: 'Create an API token, shown once',
    level: 'read',
    session: true,
    body: TokenCreateSchema,
    response: TokenDtoSchema.extend({ token: z.string() }),
    status: 201,
    mcp: SESSION,
  },
  'auth.tokens.revoke': {
    method: 'DELETE',
    path: '/auth/tokens/:id',
    tag: 'Connexion',
    summary: 'Revoke an API token',
    level: 'read',
    session: true,
    params: id,
    response: TokenDtoSchema,
    mcp: SESSION,
  },
  'auth.users.list': {
    method: 'GET',
    path: '/auth/users',
    tag: 'Connexion',
    summary: 'People who signed in',
    level: 'admin',
    session: true,
    response: z.object({ items: z.array(UserDtoSchema) }),
    mcp: SESSION,
  },
  'auth.users.patch': {
    method: 'PATCH',
    path: '/auth/users/:id',
    tag: 'Connexion',
    summary: 'Disable or enable an account',
    level: 'admin',
    session: true,
    params: id,
    body: UserPatchSchema,
    response: UserDtoSchema,
    mcp: SESSION,
  },

  // --- Credentials -----------------------------------------------------------------
  'credentials.list': {
    method: 'GET',
    path: '/credentials',
    tag: 'Clés',
    summary: 'Filtered list, most urgent first; closed and deleted entries need a status filter',
    level: 'read',
    query: credentialQuery,
    response: S.pageOf(S.CredentialDtoSchema),
    mcp: ops('list_credentials'),
  },
  'credentials.create': {
    method: 'POST',
    path: '/credentials',
    tag: 'Clés',
    summary: 'Create an entry and its first version',
    level: 'write',
    body: S.CredentialCreateSchema,
    response: S.CredentialDtoSchema,
    status: 201,
    idempotent: true,
    mcp: ops('create_credential'),
  },
  'credentials.get': {
    method: 'GET',
    path: '/credentials/:id',
    tag: 'Clés',
    summary: 'Entry, key in service, permissions and computed status',
    level: 'read',
    params: id,
    response: S.CredentialDtoSchema,
    mcp: ops('get_credential'),
  },
  'credentials.patch': {
    method: 'PATCH',
    path: '/credentials/:id',
    tag: 'Clés',
    summary: 'Change the entry',
    level: 'write',
    params: id,
    body: S.CredentialPatchSchema,
    response: S.CredentialDtoSchema,
    mcp: ops('update_credential'),
  },
  'credentials.permissions': {
    method: 'PUT',
    path: '/credentials/:id/permissions',
    tag: 'Clés',
    summary: 'Replace the permissions',
    level: 'write',
    params: id,
    body: S.PermissionsPutSchema,
    response: S.CredentialDtoSchema,
    mcp: ops('set_permissions'),
  },
  'credentials.version.patch': {
    method: 'PATCH',
    path: '/credentials/:id/versions/:no',
    tag: 'Clés',
    summary: 'Correct a date or the vault link',
    level: 'write',
    params: version,
    body: S.VersionPatchSchema,
    response: S.CredentialDtoSchema,
    mcp: ops('update_version'),
  },
  'credentials.rotate': {
    method: 'POST',
    path: '/credentials/:id/rotate',
    tag: 'Clés',
    summary: 'Declare a new version',
    level: 'write',
    params: id,
    body: S.RotateSchema,
    response: S.CredentialDtoSchema,
    idempotent: true,
    mcp: ops('rotate_credential'),
  },
  'credentials.version.revoke': {
    method: 'POST',
    path: '/credentials/:id/versions/:no/revoke',
    tag: 'Clés',
    summary: 'Confirm that a version was revoked at its issuer',
    level: 'write',
    params: version,
    body: S.RevokeSchema,
    response: S.CredentialDtoSchema,
    mcp: ops('revoke_version'),
  },
  'credentials.close': {
    method: 'POST',
    path: '/credentials/:id/close',
    tag: 'Clés',
    summary: 'Close the entry; revoked_on revokes the remaining versions',
    level: 'write',
    params: id,
    body: S.CloseSchema,
    response: S.CredentialDtoSchema,
    mcp: ops('close_credential'),
  },
  'credentials.versions': {
    method: 'GET',
    path: '/credentials/:id/versions',
    tag: 'Clés',
    summary: 'Every version, newest first',
    level: 'read',
    params: id,
    query: page,
    response: S.pageOf(S.VersionDtoSchema),
    mcp: ops('list_versions'),
  },
  'credentials.audit': {
    method: 'GET',
    path: '/credentials/:id/audit-events',
    tag: 'Clés',
    summary: 'Who changed what, before and after',
    level: 'read',
    params: id,
    query: page,
    response: S.pageOf(S.AuditDtoSchema),
    mcp: ops('get_history'),
  },
  'credentials.delete': {
    method: 'DELETE',
    path: '/credentials/:id',
    tag: 'Clés',
    summary: 'Remove the entry from the lists and stop its alerts; it can be restored',
    level: 'write',
    params: id,
    query: z.object({ revision: z.coerce.number().int().min(0).optional() }).strict(),
    response: S.CredentialDtoSchema,
    mcp: ops('delete_credential'),
  },
  'credentials.restore': {
    method: 'POST',
    path: '/credentials/:id/restore',
    tag: 'Clés',
    summary: 'Restore a deleted or closed entry',
    level: 'write',
    params: id,
    body: S.RestoreSchema,
    response: S.CredentialDtoSchema,
    mcp: ops('restore_credential'),
  },

  // --- Directory ---------------------------------------------------------------------
  ...directory('teams', 'team', 'Équipes', S.TeamDtoSchema, S.TeamCreateSchema, S.TeamPatchSchema),
  ...directory(
    'people',
    'person',
    'Personnes',
    S.PersonDtoSchema,
    S.PersonCreateSchema,
    S.PersonPatchSchema,
  ),
  ...directory(
    'projects',
    'project',
    'Projets',
    S.ProjectDtoSchema,
    S.ProjectCreateSchema,
    S.ProjectPatchSchema,
  ),
  ...directory('apps', 'app', 'Applications', S.AppDtoSchema, S.AppCreateSchema, S.AppPatchSchema),

  // --- Alerts ----------------------------------------------------------------------------
  'policies.list': {
    method: 'GET',
    path: '/alert-policies',
    tag: 'Alertes',
    summary: 'Alert policies',
    level: 'read',
    query: page,
    response: S.pageOf(S.PolicyDtoSchema),
    mcp: ops('list_alert_policies'),
  },
  'policies.create': {
    method: 'POST',
    path: '/alert-policies',
    tag: 'Alertes',
    summary: 'Create a policy',
    level: 'write',
    body: S.PolicyCreateSchema,
    response: S.PolicyDtoSchema,
    status: 201,
    mcp: ops('create_alert_policy'),
  },
  'policies.get': {
    method: 'GET',
    path: '/alert-policies/:id',
    tag: 'Alertes',
    summary: 'One policy',
    level: 'read',
    params: id,
    response: S.PolicyDtoSchema,
    mcp: ops('list_alert_policies'),
  },
  'policies.patch': {
    method: 'PATCH',
    path: '/alert-policies/:id',
    tag: 'Alertes',
    summary: 'Change thresholds; applied at the next daily run',
    level: 'write',
    params: id,
    body: S.PolicyPatchSchema,
    response: S.PolicyDtoSchema,
    mcp: ops('update_alert_policy'),
  },
  'policies.preview': {
    method: 'POST',
    path: '/alert-policies/:id/preview',
    tag: 'Alertes',
    summary: 'Count the alerts that would be raised, without saving anything',
    level: 'read',
    params: id,
    body: S.PolicyPreviewSchema,
    response: S.PolicyPreviewDtoSchema,
    mcp: { excluded: 'simulation; the approval screen shows the change itself' },
  },
  'settings.alerts.get': {
    method: 'GET',
    path: '/settings/alerts',
    tag: 'Alertes',
    summary: 'Time of the daily run, time zone, digest day',
    level: 'read',
    response: S.AlertSettingsDtoSchema,
    mcp: { excluded: 'returned by update_alert_settings; no business data' },
  },
  'settings.alerts.patch': {
    method: 'PATCH',
    path: '/settings/alerts',
    tag: 'Alertes',
    summary: 'Change the time, the zone or the digest day',
    level: 'write',
    body: S.AlertSettingsPatchSchema,
    response: S.AlertSettingsDtoSchema,
    mcp: ops('update_alert_settings'),
  },
  'alerts.list': {
    method: 'GET',
    path: '/alerts',
    tag: 'Alertes',
    summary: 'Alerts, most urgent first',
    level: 'read',
    query: z.object({ ...S.PageQueryFields, ...S.AlertFilterFields }).strict(),
    response: S.pageOf(S.AlertDtoSchema),
    mcp: ops('list_alerts'),
  },
  'alerts.acknowledge': {
    method: 'POST',
    path: '/alerts/:id/acknowledge',
    tag: 'Alertes',
    summary: 'Take charge of an alert',
    level: 'acknowledge',
    params: id,
    response: S.AlertDtoSchema,
    mcp: ops('acknowledge_alert'),
  },
  'events.list': {
    method: 'GET',
    path: '/events',
    tag: 'Alertes',
    summary: 'Ordered feed; 410 cursor_reset after a backup was restored',
    level: 'read',
    query: z.object(S.EventsQueryFields).strict(),
    response: S.EventsPageSchema,
    mcp: ops('list_events'),
  },
  'connectors.list': {
    method: 'GET',
    path: '/connectors',
    tag: 'Alertes',
    summary: 'Slack destinations',
    level: 'admin',
    query: page,
    response: S.pageOf(S.ConnectorDtoSchema),
    mcp: ADMIN,
  },
  'connectors.create': {
    method: 'POST',
    path: '/connectors',
    tag: 'Alertes',
    summary: 'Create a destination; it holds the name of a variable, never a token',
    level: 'admin',
    body: S.ConnectorCreateSchema,
    response: S.ConnectorDtoSchema,
    status: 201,
    mcp: ADMIN,
  },
  'connectors.get': {
    method: 'GET',
    path: '/connectors/:id',
    tag: 'Alertes',
    summary: 'One destination',
    level: 'admin',
    params: id,
    response: S.ConnectorDtoSchema,
    mcp: ADMIN,
  },
  'connectors.patch': {
    method: 'PATCH',
    path: '/connectors/:id',
    tag: 'Alertes',
    summary: 'Change or switch a destination',
    level: 'admin',
    params: id,
    body: S.ConnectorPatchSchema,
    response: S.ConnectorDtoSchema,
    mcp: ADMIN,
  },
  'connectors.test': {
    method: 'POST',
    path: '/connectors/:id/test',
    tag: 'Alertes',
    summary: 'Send a test message',
    level: 'admin',
    params: id,
    body: S.ConnectorTestSchema,
    response: S.DeliveryDtoSchema,
    ungated: true,
    mcp: ADMIN,
  },
  'deliveries.list': {
    method: 'GET',
    path: '/deliveries',
    tag: 'Alertes',
    summary: 'Messages to send, sent or given up',
    level: 'read',
    query: z
      .object({
        ...S.PageQueryFields,
        state: z.enum(['pending', 'sent', 'dead', 'cancelled']).optional(),
      })
      .strict(),
    response: S.pageOf(S.DeliveryDtoSchema),
    mcp: { excluded: 'delivery plumbing; list_events reports delivery.dead' },
  },
  'deliveries.retry': {
    method: 'POST',
    path: '/deliveries/:id/retry',
    tag: 'Alertes',
    summary: 'Try a failed message again',
    level: 'write',
    params: id,
    response: S.DeliveryDtoSchema,
    mcp: ADMIN,
  },

  // --- Reading and exports ----------------------------------------------------------------
  summary: {
    method: 'GET',
    path: '/summary',
    tag: 'Lecture',
    summary: 'Counters by status, team and project',
    level: 'read',
    response: S.SummaryDtoSchema,
    mcp: ops('get_summary'),
  },
  search: {
    method: 'GET',
    path: '/search',
    tag: 'Lecture',
    summary: 'Search entries and the directory, accents ignored',
    level: 'read',
    query: z.object({ q: S.requiredText(200) }).strict(),
    response: S.SearchDtoSchema,
    mcp: ops('search'),
  },
  'exports.csv': {
    method: 'GET',
    path: '/exports/credentials.csv',
    tag: 'Lecture',
    summary: 'CSV of the filtered entries',
    level: 'read',
    query: S.CredentialFilterSchema,
    response: 'text/csv',
    mcp: ops('export_credentials_csv'),
  },
  'exports.ics': {
    method: 'GET',
    path: '/exports/calendar.ics',
    tag: 'Lecture',
    summary: 'Calendar of the due dates',
    level: 'read',
    query: S.CredentialFilterSchema,
    response: 'text/calendar',
    mcp: ops('export_calendar_ics'),
  },

  // --- Instance -------------------------------------------------------------------------------
  'diagnostics.run': {
    method: 'POST',
    path: '/diagnostics/run',
    tag: 'Instance',
    summary: 'Run the self-check; changes no entry',
    level: 'admin',
    body: z.object({ send_test: z.boolean().default(false) }).strict(),
    response: S.DiagnosticsDtoSchema,
    ungated: true,
    mcp: ADMIN,
  },
  'diagnostics.latest': {
    method: 'GET',
    path: '/diagnostics/latest',
    tag: 'Instance',
    summary: 'Last self-check',
    level: 'read',
    response: S.DiagnosticsDtoSchema.nullable(),
    ungated: true,
    mcp: ADMIN,
  },
  'imports.upload': {
    method: 'POST',
    path: '/imports',
    tag: 'Instance',
    summary: 'Read a CSV or XLSX file; a file that contains a key is refused and not stored',
    level: 'write',
    multipart: true,
    response: S.ImportUploadDtoSchema,
    status: 201,
    mcp: FILE,
  },
  'imports.mapping': {
    method: 'PUT',
    path: '/imports/:id/mapping',
    tag: 'Instance',
    summary: 'Map the columns and preview',
    level: 'write',
    params: id,
    body: S.ImportMappingSchema,
    response: S.ImportPreviewDtoSchema,
    mcp: FILE,
  },
  'imports.preview': {
    method: 'GET',
    path: '/imports/:id/preview',
    tag: 'Instance',
    summary: 'Preview of the import',
    level: 'read',
    params: id,
    response: S.ImportPreviewDtoSchema,
    mcp: FILE,
  },
  'imports.apply': {
    method: 'POST',
    path: '/imports/:id/apply',
    tag: 'Instance',
    summary: 'Back up, then create every valid row in one transaction',
    level: 'write',
    params: id,
    response: S.ImportPreviewDtoSchema,
    mcp: FILE,
  },
  'imports.cancel': {
    method: 'DELETE',
    path: '/imports/:id',
    tag: 'Instance',
    summary: 'Forget the import',
    level: 'write',
    params: id,
    response: Ok,
    mcp: FILE,
  },
  'backups.list': {
    method: 'GET',
    path: '/backups',
    tag: 'Instance',
    summary: 'Backups',
    level: 'admin',
    query: page,
    response: S.pageOf(S.BackupDtoSchema),
    mcp: ADMIN,
  },
  'backups.create': {
    method: 'POST',
    path: '/backups',
    tag: 'Instance',
    summary: 'Create a verified backup',
    level: 'admin',
    response: S.BackupDtoSchema,
    status: 201,
    mcp: ADMIN,
  },
  'backups.preview': {
    method: 'POST',
    path: '/backups/:id/restore-preview',
    tag: 'Instance',
    summary: 'What a restore would lose',
    level: 'admin',
    params: id,
    response: z.object({
      id: z.string(),
      backup_id: z.string(),
      source_hash_sha256: z.string(),
      schema_version: z.number(),
      expires_at: z.string(),
      losses: z.object({ credentials: z.number(), versions: z.number(), audit_events: z.number() }),
    }),
    status: 201,
    mcp: ADMIN,
  },
  'backups.restore': {
    method: 'POST',
    path: '/backups/:id/restore',
    tag: 'Instance',
    summary: 'Restore a backup',
    level: 'admin',
    params: id,
    body: z.object({ preview_id: z.uuid() }).strict(),
    response: z.object({ restored: z.literal(true), feed_id: z.string() }),
    ungated: true,
    mcp: ADMIN,
  },

  // --- AI ----------------------------------------------------------------------------------------
  'mcp.policy.get': {
    method: 'GET',
    path: '/mcp-policy',
    tag: 'IA',
    summary: 'What the MCP server may do',
    level: 'read',
    response: S.McpPolicyDtoSchema,
    mcp: SESSION,
  },
  'mcp.policy.put': {
    method: 'PUT',
    path: '/mcp-policy',
    tag: 'IA',
    summary: 'Change the MCP permissions',
    level: 'admin',
    session: true,
    body: S.McpPolicyPatchSchema,
    response: S.McpPolicyDtoSchema,
    mcp: SESSION,
  },
  'proposals.list': {
    method: 'GET',
    path: '/mcp-proposals',
    tag: 'IA',
    summary: 'AI proposals',
    level: 'read',
    query: z
      .object({
        ...S.PageQueryFields,
        state: z.enum(['pending', 'applied', 'rejected', 'expired']).optional(),
      })
      .strict(),
    response: S.pageOf(S.ProposalDtoSchema),
    mcp: ops('list_proposals'),
  },
  'proposals.get': {
    method: 'GET',
    path: '/mcp-proposals/:id',
    tag: 'IA',
    summary: 'One proposal, line by line',
    level: 'read',
    params: id,
    response: S.ProposalDtoSchema,
    mcp: ops('get_proposal'),
  },
  'proposals.approve': {
    method: 'POST',
    path: '/mcp-proposals/:id/approve',
    tag: 'IA',
    summary: 'Apply the chosen lines in one transaction',
    level: 'write',
    session: true,
    params: id,
    body: S.ApproveSchema,
    response: S.ProposalDtoSchema,
    mcp: SESSION,
  },
  'proposals.reject': {
    method: 'POST',
    path: '/mcp-proposals/:id/reject',
    tag: 'IA',
    summary: 'Reject the whole proposal',
    level: 'write',
    session: true,
    params: id,
    response: S.ProposalDtoSchema,
    mcp: SESSION,
  },
} satisfies Record<string, RouteDef>;

export type RouteId = keyof typeof ROUTES;

function directory<P extends string>(
  plural: P,
  singular: string,
  label: string,
  dto: z.ZodType,
  create: z.ZodType,
  patch: z.ZodType,
) {
  const base = { tag: 'Annuaire' };
  return {
    [`${plural}.list`]: {
      ...base,
      method: 'GET',
      path: `/${plural}`,
      summary: `${label} : list`,
      level: 'read',
      query: listQuery,
      response: S.pageOf(dto),
      mcp: ops(`list_${plural}`),
    },
    [`${plural}.create`]: {
      ...base,
      method: 'POST',
      path: `/${plural}`,
      summary: `${label} : create`,
      level: 'write',
      body: create,
      response: dto,
      status: 201,
      mcp: ops(`create_${singular}`),
    },
    [`${plural}.get`]: {
      ...base,
      method: 'GET',
      path: `/${plural}/:id`,
      summary: `${label} : read one`,
      level: 'read',
      params: id,
      response: dto,
      mcp: ops(`list_${plural}`),
    },
    [`${plural}.patch`]: {
      ...base,
      method: 'PATCH',
      path: `/${plural}/:id`,
      summary: `${label} : change or archive`,
      level: 'write',
      params: id,
      body: patch,
      response: dto,
      mcp: ops(`update_${singular}`),
    },
  } as Record<`${P}.${'list' | 'create' | 'get' | 'patch'}`, RouteDef>;
}

/** Fastify pattern of a route: routes are registered under `/api`, served as `/api/v1`. */
export function patternOf(def: RouteDef): string {
  return def.root ? def.path : `/api${def.path}`;
}

/** Public URL of a route, as documented. */
export function publicPathOf(def: RouteDef): string {
  return def.root ? def.path : `/api/v1${def.path}`;
}

const byPattern = new Map<string, RouteDef>(
  (Object.values(ROUTES) as RouteDef[]).map((def) => [`${def.method} ${patternOf(def)}`, def]),
);

export function findRoute(method: string, pattern: string | undefined): RouteDef | undefined {
  return byPattern.get(`${method === 'HEAD' ? 'GET' : method} ${pattern ?? ''}`);
}
