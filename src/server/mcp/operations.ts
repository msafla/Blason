import { z } from 'zod';
import type { McpPermission, McpPolicyDto } from '../../shared/schemas';
import * as S from '../../shared/schemas';

/**
 * Every business operation of BLASON is reachable through MCP. Reads run
 * directly; every write only creates a proposal that a person approves in the
 * interface. This file holds the contracts shared by the backend and by the
 * stdio adapter; it opens neither database nor network.
 */

const Uuid = z.uuid();
const Pagination = {
  page: z.number().int().min(1).optional(),
  page_size: z.number().int().min(1).max(100).optional(),
};
const Search = { search: S.optionalText(200).optional(), ...Pagination };
const Empty = z.object({}).strict();
const ById = z.object({ id: Uuid }).strict();
const ByIdPage = z.object({ id: Uuid, ...Pagination }).strict();

const ExportSchema = z.object({
  filename: z.string(),
  mime_type: z.string(),
  content: z.string(),
});

export type ReadOperation = {
  permission: McpPermission;
  description: string;
  input: z.ZodObject;
  output: z.ZodType;
  /** Path under `/api`; `:id` comes from the input, the rest becomes the query. */
  path: string;
  export?: { filename: string; mime_type: string };
};

function read(description: string, path: string, input: z.ZodObject, output: z.ZodType) {
  return { permission: 'read_enabled', description, path, input, output } as ReadOperation;
}

export const READ_OPERATIONS = {
  list_credentials: read(
    'List API keys (metadata only), most urgent first. Closed and deleted entries only appear with status "closed" or "deleted". days_left and status are computed by the server: do not recompute them.',
    '/credentials',
    z
      .object({
        ...S.CredentialFilterFields,
        sort: z.enum(S.CREDENTIAL_SORTS).optional(),
        ...Pagination,
      })
      .strict(),
    S.pageOf(S.CredentialDtoSchema),
  ),
  get_credential: read(
    'Get one key: dates, permissions, owner, computed status and next_actions.',
    '/credentials/:id',
    ById,
    S.CredentialDtoSchema,
  ),
  list_versions: read(
    'List the versions of a key, newest first (one version per real key).',
    '/credentials/:id/versions',
    ByIdPage,
    S.pageOf(S.VersionDtoSchema),
  ),
  get_history: read(
    'Get the audit history of a key: who changed what, when, before and after.',
    '/credentials/:id/audit-events',
    ByIdPage,
    S.pageOf(S.AuditDtoSchema),
  ),
  list_alerts: read(
    'List alerts, most urgent first.',
    '/alerts',
    z.object({ ...S.AlertFilterFields, ...Pagination }).strict(),
    S.pageOf(S.AlertDtoSchema),
  ),
  get_summary: read(
    'Get the counters by status, team and project.',
    '/summary',
    Empty,
    S.SummaryDtoSchema,
  ),
  search: read(
    'Search keys, projects, teams, people and applications; accents are ignored.',
    '/search',
    z.object({ query: S.requiredText(200) }).strict(),
    S.SearchDtoSchema,
  ),
  list_teams: read(
    'List the teams.',
    '/teams',
    z.object(Search).strict(),
    S.pageOf(S.TeamDtoSchema),
  ),
  list_people: read(
    'List the people.',
    '/people',
    z.object(Search).strict(),
    S.pageOf(S.PersonDtoSchema),
  ),
  list_projects: read(
    'List the projects.',
    '/projects',
    z.object(Search).strict(),
    S.pageOf(S.ProjectDtoSchema),
  ),
  list_apps: read(
    'List the applications that issue keys (GitHub, Stripe…).',
    '/apps',
    z.object(Search).strict(),
    S.pageOf(S.AppDtoSchema),
  ),
  list_alert_policies: read(
    'List the alert policies and their thresholds.',
    '/alert-policies',
    z.object(Pagination).strict(),
    S.pageOf(S.PolicyDtoSchema),
  ),
  list_events: read(
    'Read the ordered event feed after a cursor. Error cursor_reset means that a backup was restored: start again from after=0.',
    '/events',
    z
      .object({
        after: z.number().int().min(0).optional(),
        feed: Uuid.optional(),
        limit: z.number().int().min(1).max(500).optional(),
      })
      .strict(),
    S.EventsPageSchema,
  ),
  list_proposals: read(
    'List the write proposals and the state of each line.',
    '/mcp-proposals',
    z
      .object({
        state: z.enum(['pending', 'applied', 'rejected', 'expired']).optional(),
        ...Pagination,
      })
      .strict(),
    S.pageOf(S.ProposalDtoSchema),
  ),
  get_proposal: read(
    'Get one write proposal, with the before/after of each line and its result once applied.',
    '/mcp-proposals/:id',
    ById,
    S.ProposalDtoSchema,
  ),
  export_credentials_csv: {
    permission: 'exports_enabled',
    description: 'Export the filtered keys as CSV text (200 KB at most: filter beyond that).',
    path: '/exports/credentials.csv',
    input: S.CredentialFilterSchema,
    output: ExportSchema,
    export: { filename: 'credentials.csv', mime_type: 'text/csv' },
  } as ReadOperation,
  export_calendar_ics: {
    permission: 'exports_enabled',
    description: 'Export the due dates of the filtered keys as an iCalendar file (200 KB at most).',
    path: '/exports/calendar.ics',
    input: S.CredentialFilterSchema,
    output: ExportSchema,
    export: { filename: 'calendar.ics', mime_type: 'text/calendar' },
  } as ReadOperation,
} satisfies Record<string, ReadOperation>;

export type WriteOperation = {
  permission: McpPermission;
  description: string;
  input: z.ZodType;
};

/** Optional proof of the state that was read; without it, the state at proposal time is used. */
const revision = {
  revision: z.number().int().min(0).optional().describe('Refuses the change if the object moved'),
};
const ref = { id: S.RefSchema.describe('Identifier or short name (e-mail for a person)') };

const write = <T extends z.ZodType>(permission: McpPermission, description: string, input: T) => ({
  permission,
  description,
  input,
});
const change = <T extends z.ZodRawShape>(
  fields: z.ZodObject<T>,
  target: { id: z.ZodType<string> } = { id: Uuid },
) =>
  fields
    .extend({ ...target, ...revision })
    .strict()
    .refine((value) => Object.keys(value).some((key) => key !== 'id' && key !== 'revision'), {
      message: 'empty_patch',
    });
const targeted = <T extends z.ZodRawShape>(fields: z.ZodObject<T>) =>
  fields.extend({ id: Uuid, ...revision }).strict();
const versioned = <T extends z.ZodRawShape>(fields: z.ZodObject<T>) =>
  fields.extend({ id: Uuid, version_no: z.number().int().min(1), ...revision }).strict();

export const WRITE_OPERATIONS = {
  create_team: write('directory_enabled', 'Propose creating a team.', S.TeamCreateSchema),
  update_team: write(
    'directory_enabled',
    'Propose changing or archiving a team.',
    change(S.TeamPatchFields, ref),
  ),
  create_person: write('directory_enabled', 'Propose adding a person.', S.PersonCreateSchema),
  update_person: write(
    'directory_enabled',
    'Propose changing a person; status "left" marks a departure.',
    change(S.PersonPatchFields, ref),
  ),
  create_project: write('directory_enabled', 'Propose creating a project.', S.ProjectCreateSchema),
  update_project: write(
    'directory_enabled',
    'Propose changing or archiving a project.',
    change(S.ProjectPatchFields, ref),
  ),
  create_app: write(
    'directory_enabled',
    'Propose adding an application that issues keys.',
    S.AppCreateSchema,
  ),
  update_app: write(
    'directory_enabled',
    'Propose changing an application.',
    change(S.AppPatchFields, ref),
  ),
  create_credential: write(
    'credentials_enabled',
    'Propose registering a key: metadata only, NEVER the key itself. project, app, team and owner accept a short name. Give version.expires_on; for a key that never expires, version.review_on and version.no_expiry_reason.',
    S.CredentialCreateSchema,
  ),
  update_credential: write(
    'credentials_enabled',
    'Propose changing the entry of a key (name, project, owner, usage…). Dates have their own operation.',
    change(S.CredentialPatchFields),
  ),
  set_permissions: write(
    'credentials_enabled',
    'Propose replacing the permissions of a key.',
    targeted(S.PermissionsPutFields),
  ),
  update_version: write(
    'credentials_enabled',
    'Propose correcting a wrong date or the vault link of a version. For a renewed key, use rotate_credential.',
    S.VersionPatchFields.extend({ id: Uuid, version_no: z.number().int().min(1), ...revision })
      .strict()
      .refine(
        (value) =>
          Object.keys(value).some((key) => !['id', 'version_no', 'revision'].includes(key)),
        { message: 'empty_patch' },
      ),
  ),
  close_credential: write(
    'credentials_enabled',
    'Propose closing an unused key. revoked_on revokes the versions that still work.',
    targeted(S.CloseFields),
  ),
  delete_credential: write(
    'credentials_enabled',
    'Propose removing a duplicate or mistaken entry; it can be restored.',
    targeted(Empty),
  ),
  restore_credential: write(
    'credentials_enabled',
    'Propose restoring a closed or deleted entry.',
    targeted(S.RestoreFields),
  ),
  rotate_credential: write(
    'rotation_enabled',
    'Propose declaring a renewed key. previous says what happens to the old one: supersede with revoke_by when both work, revoked with revoked_on when it is already cut.',
    targeted(S.RotateFields),
  ),
  revoke_version: write(
    'rotation_enabled',
    'Propose confirming that a version was revoked at its issuer.',
    versioned(S.RevokeFields),
  ),
  acknowledge_alert: write('alerts_enabled', 'Propose taking charge of an alert.', ById),
  create_alert_policy: write(
    'alerts_enabled',
    'Propose creating an alert policy (1 to 10 thresholds).',
    S.PolicyCreateSchema,
  ),
  update_alert_policy: write(
    'alerts_enabled',
    'Propose changing alert thresholds; applied at the next daily run.',
    change(S.PolicyPatchFields, ref),
  ),
  update_alert_settings: write(
    'alerts_enabled',
    'Propose changing the time of the daily run, the time zone or the digest day.',
    S.AlertSettingsFields.extend(revision)
      .strict()
      .refine((value) => Object.keys(value).some((key) => key !== 'revision'), {
        message: 'empty_patch',
      }),
  ),
} satisfies Record<string, WriteOperation>;

export type ReadName = keyof typeof READ_OPERATIONS;
export type WriteName = keyof typeof WRITE_OPERATIONS;
export const WRITE_NAMES = Object.keys(WRITE_OPERATIONS) as WriteName[];
export const BATCH = 'propose_batch';

export const isRead = (name: string): name is ReadName => Object.hasOwn(READ_OPERATIONS, name);
export const isWrite = (name: string): name is WriteName => Object.hasOwn(WRITE_OPERATIONS, name);

export const OPERATION_NAMES: string[] = [...Object.keys(READ_OPERATIONS), ...WRITE_NAMES, BATCH];

type Switches = Omit<McpPolicyDto, 'updated_at'>;

export function defaultMcpPolicy(): Switches {
  return {
    read_enabled: true,
    exports_enabled: true,
    directory_enabled: false,
    credentials_enabled: false,
    rotation_enabled: false,
    alerts_enabled: false,
    // Off until the server says otherwise: the adapter never assumes that it may ask.
    assistant_approval: false,
  };
}

/** A batch is offered as soon as one kind of write is; each line is checked on its own. */
export function isEnabled(policy: Switches, name: string): boolean {
  if (isRead(name)) return policy[READ_OPERATIONS[name].permission];
  if (isWrite(name)) return policy[WRITE_OPERATIONS[name].permission];
  return name === BATCH && WRITE_NAMES.some((write) => policy[WRITE_OPERATIONS[write].permission]);
}
