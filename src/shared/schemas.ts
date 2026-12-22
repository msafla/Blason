import { z } from 'zod';

/**
 * Shared strict contracts. The server is the only authority for business rules;
 * UI and MCP consume these schemas and never re-implement them.
 */

// ---------------------------------------------------------------------------
// Civil dates (no `new Date('YYYY-MM-DD')`; arithmetic only)
// ---------------------------------------------------------------------------

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  if (month === 2 && isLeapYear(year)) return 29;
  return DAYS_IN_MONTH[month - 1] ?? 0;
}

export function isRealCivilDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > daysInMonth(year, month)) return false;
  return true;
}

export const CivilDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, { message: 'invalid_date_format' })
  .refine(isRealCivilDate, { message: 'nonexistent_date' });

export type CivilDate = z.infer<typeof CivilDateSchema>;

// ---------------------------------------------------------------------------
// Text normalization and control-character policy
// ---------------------------------------------------------------------------

export function codePointLength(value: string): number {
  return [...value].length;
}

/**
 * Normalizes CRLF / lone CR to LF. Returns null when a forbidden control
 * character is present. TAB and LF are allowed only when `allowNewlines`.
 */
export function normalizeControls(value: string, allowNewlines: boolean): string | null {
  const normalized = value.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  for (const char of normalized) {
    const code = char.codePointAt(0) ?? 0;
    const isTab = code === 0x09;
    const isLf = code === 0x0a;
    if (isLf) {
      if (!allowNewlines) return null;
      continue;
    }
    if (isTab) {
      if (!allowNewlines) return null;
      continue;
    }
    const isC0 = code <= 0x1f;
    const isDel = code === 0x7f;
    const isC1 = code >= 0x80 && code <= 0x9f;
    if (isC0 || isDel || isC1) return null;
  }
  return normalized;
}

type TextOptions = {
  min: number;
  max: number;
  allowNewlines?: boolean;
};

function textSchema(options: TextOptions) {
  const { min, max, allowNewlines = false } = options;
  return z
    .string()
    .transform((value) => value.normalize('NFC').trim())
    .superRefine((value, ctx) => {
      const normalized = normalizeControls(value, allowNewlines);
      if (normalized === null) {
        ctx.addIssue({ code: 'custom', message: 'forbidden_control_characters' });
        return;
      }
      const length = codePointLength(normalized);
      if (length < min || length > max) {
        ctx.addIssue({ code: 'custom', message: 'invalid_length' });
      }
    })
    .transform((value) => normalizeControls(value, allowNewlines) ?? value);
}

/** 1..max single-line text, no control characters. */
export const requiredText = (max: number) => textSchema({ min: 1, max });

/** 0..max single-line text. */
export const optionalText = (max: number) => textSchema({ min: 0, max });

/** 1..max multiline text (LF and TAB allowed, normalized to LF). */
export const requiredMultiline = (max: number) => textSchema({ min: 1, max, allowNewlines: true });

/** 0..max multiline text (LF and TAB allowed, normalized to LF). */
export const optionalMultiline = (max: number) => textSchema({ min: 0, max, allowNewlines: true });

/** Short name accepted everywhere in place of an identifier. */
export const SlugSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]*$/, { message: 'invalid_slug' })
  .max(64);

/** An identifier or a short name (slug, or e-mail for a person). */
export const RefSchema = z.string().trim().min(1).max(254);

const Uuid = z.uuid();

function hasCredentials(value: string): boolean {
  try {
    const url = new URL(value);
    return url.username !== '' || url.password !== '';
  } catch {
    return true;
  }
}

/** `https://` and (vault only) `op://`; never an embedded user or password. */
function linkSchema(protocols: string[]) {
  return z
    .string()
    .trim()
    .max(2000)
    .refine((value) => URL.canParse(value) && protocols.includes(new URL(value).protocol), {
      message: 'invalid_url_scheme',
    })
    .refine((value) => !hasCredentials(value), { message: 'url_with_credentials' })
    .refine((value) => normalizeControls(value, false) !== null, {
      message: 'forbidden_control_characters',
    });
}
export const VaultUrlSchema = linkSchema(['https:', 'op:']);
export const ConsoleUrlSchema = linkSchema(['https:']);

// ---------------------------------------------------------------------------
// Closed enums
// ---------------------------------------------------------------------------

export const ENVIRONMENTS = ['production', 'staging', 'development', 'shared'] as const;
export const EnvironmentSchema = z.enum(ENVIRONMENTS);
export const KINDS = [
  'api_key',
  'access_token',
  'oauth_client',
  'webhook_secret',
  'service_account',
  'other',
] as const;
export const KindSchema = z.enum(KINDS);
export const LEVELS = ['read', 'write', 'admin'] as const;
export const LevelSchema = z.enum(LEVELS);
export const SEVERITIES = ['info', 'warning', 'critical'] as const;
export const SeveritySchema = z.enum(SEVERITIES);
export type Severity = z.infer<typeof SeveritySchema>;
export const STATUSES = [
  'needs_version',
  'expired',
  'critical',
  'expiring',
  'no_expiry',
  'valid',
  'closed',
  'deleted',
] as const;
export const StatusSchema = z.enum(STATUSES);
export type CredentialStatus = z.infer<typeof StatusSchema>;
export const RECIPIENTS = ['channel', 'owner', 'backup'] as const;
export const RecipientSchema = z.enum(RECIPIENTS);
export type Recipient = z.infer<typeof RecipientSchema>;

export const EVENT_TYPES = [
  'credential.created',
  'credential.updated',
  'credential.expiring',
  'credential.expired',
  'credential.review_due',
  'credential.rotated',
  'credential.revoke_due',
  'credential.revoked',
  'credential.closed',
  'alert.acknowledged',
  'delivery.dead',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

const Revision = z.number().int().min(0);
const nonEmpty = (value: object) => Object.keys(value).some((key) => key !== 'revision');
const EMPTY = { message: 'empty_patch' };

// ---------------------------------------------------------------------------
// Directory
// ---------------------------------------------------------------------------

export const SlackChannelSchema = z
  .string()
  .regex(/^[CGD][A-Z0-9]{5,20}$/, { message: 'invalid_slack_channel_id' });
export const SlackUserSchema = z
  .string()
  .regex(/^[UW][A-Z0-9]{5,20}$/, { message: 'invalid_slack_user_id' });
const EmailSchema = z.email({ message: 'invalid_email' }).max(254).toLowerCase();

export const TeamCreateSchema = z
  .object({
    slug: SlugSchema,
    name: requiredText(120),
    slack_channel_id: SlackChannelSchema.nullable().optional(),
  })
  .strict();
export const TeamPatchFields = z
  .object({
    slug: SlugSchema.optional(),
    name: requiredText(120).optional(),
    slack_channel_id: SlackChannelSchema.nullable().optional(),
    status: z.enum(['active', 'archived']).optional(),
  })
  .strict();
export const PersonCreateSchema = z
  .object({
    display_name: requiredText(120),
    email: EmailSchema.nullable().optional(),
    slack_user_id: SlackUserSchema.nullable().optional(),
    team: RefSchema,
  })
  .strict();
export const PersonPatchFields = z
  .object({
    display_name: requiredText(120).optional(),
    email: EmailSchema.nullable().optional(),
    slack_user_id: SlackUserSchema.nullable().optional(),
    team: RefSchema.optional(),
    status: z.enum(['active', 'left']).optional(),
  })
  .strict();
export const ProjectCreateSchema = z
  .object({
    slug: SlugSchema,
    name: requiredText(120),
    description: optionalMultiline(2000).optional(),
    team: RefSchema,
  })
  .strict();
export const ProjectPatchFields = z
  .object({
    slug: SlugSchema.optional(),
    name: requiredText(120).optional(),
    description: optionalMultiline(2000).optional(),
    team: RefSchema.optional(),
    status: z.enum(['active', 'archived']).optional(),
  })
  .strict();
const Lifetime = z.number().int().min(1).max(3650).nullable();
export const AppCreateSchema = z
  .object({
    slug: SlugSchema,
    label: requiredText(120),
    console_url: ConsoleUrlSchema.nullable().optional(),
    default_lifetime_days: Lifetime.optional(),
  })
  .strict();
export const AppPatchFields = z
  .object({
    slug: SlugSchema.optional(),
    label: requiredText(120).optional(),
    console_url: ConsoleUrlSchema.nullable().optional(),
    default_lifetime_days: Lifetime.optional(),
  })
  .strict();

/** HTTP form of a change: `revision` proves which state the caller read. */
export function withRevision<T extends z.ZodRawShape>(schema: z.ZodObject<T>) {
  return schema.extend({ revision: Revision }).strict().refine(nonEmpty, EMPTY);
}
export const TeamPatchSchema = withRevision(TeamPatchFields);
export const PersonPatchSchema = withRevision(PersonPatchFields);
export const ProjectPatchSchema = withRevision(ProjectPatchFields);
export const AppPatchSchema = withRevision(AppPatchFields);

const Stamps = { revision: z.number(), created_at: z.string(), updated_at: z.string() };
export const TeamDtoSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  slack_channel_id: z.string().nullable(),
  status: z.enum(['active', 'archived']),
  credentials: z.number().describe('Active keys owned by the team'),
  ...Stamps,
});
export type TeamDto = z.infer<typeof TeamDtoSchema>;
const TeamRefSchema = z.object({ id: z.string(), slug: z.string(), name: z.string() });
export const PersonDtoSchema = z.object({
  id: z.string(),
  display_name: z.string(),
  email: z.string().nullable(),
  slack_user_id: z.string().nullable(),
  team: TeamRefSchema,
  status: z.enum(['active', 'left']),
  credentials: z.number().describe('Active keys this person answers for'),
  ...Stamps,
});
export type PersonDto = z.infer<typeof PersonDtoSchema>;
export const ProjectDtoSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  description: z.string(),
  team: TeamRefSchema,
  status: z.enum(['active', 'archived']),
  credentials: z.number(),
  ...Stamps,
});
export type ProjectDto = z.infer<typeof ProjectDtoSchema>;
export const AppDtoSchema = z.object({
  id: z.string(),
  slug: z.string(),
  label: z.string(),
  console_url: z.string().nullable(),
  default_lifetime_days: z.number().nullable(),
  credentials: z.number(),
  ...Stamps,
});
export type AppDto = z.infer<typeof AppDtoSchema>;

// ---------------------------------------------------------------------------
// Credentials
// ---------------------------------------------------------------------------

export const PermissionSchema = z
  .object({ permission: requiredText(120), level: LevelSchema })
  .strict();
export type Permission = z.infer<typeof PermissionSchema>;
export const PermissionsSchema = z
  .array(PermissionSchema)
  .min(1)
  .max(100)
  .refine((list) => new Set(list.map((item) => item.permission)).size === list.length, {
    message: 'duplicate_permission',
  });

export const KeyHintSchema = z
  .string()
  .regex(/^[\x21-\x7e]{2,4}$/, { message: 'key_hint_2_to_4_characters' });

/** Dates of a real key. The rule "expiry, or review date and reason" is checked by the domain. */
export const VersionInputSchema = z
  .object({
    issued_on: CivilDateSchema,
    expires_on: CivilDateSchema.nullable().optional(),
    review_on: CivilDateSchema.nullable().optional(),
    no_expiry_reason: requiredText(300).nullable().optional(),
    vault_url: VaultUrlSchema.nullable().optional(),
    key_hint: KeyHintSchema.nullable().optional(),
  })
  .strict();
export type VersionInput = z.infer<typeof VersionInputSchema>;

export const CredentialCreateSchema = z
  .object({
    name: requiredText(120),
    project: RefSchema,
    app: RefSchema,
    team: RefSchema,
    owner: RefSchema.nullable().optional(),
    backup_owner: RefSchema.nullable().optional(),
    kind: KindSchema.default('api_key'),
    environment: EnvironmentSchema,
    usage_note: optionalMultiline(2000).optional(),
    alert_policy: RefSchema.nullable().optional(),
    permissions: PermissionsSchema,
    version: VersionInputSchema,
  })
  .strict();
export type CredentialCreate = z.infer<typeof CredentialCreateSchema>;

export const CredentialPatchFields = z
  .object({
    name: requiredText(120).optional(),
    project: RefSchema.optional(),
    app: RefSchema.optional(),
    team: RefSchema.optional(),
    owner: RefSchema.nullable().optional(),
    backup_owner: RefSchema.nullable().optional(),
    kind: KindSchema.optional(),
    environment: EnvironmentSchema.optional(),
    usage_note: optionalMultiline(2000).optional(),
    alert_policy: RefSchema.nullable().optional(),
  })
  .strict();
export type CredentialPatch = z.infer<typeof CredentialPatchFields>;
export const CredentialPatchSchema = withRevision(CredentialPatchFields);

export const PermissionsPutFields = z.object({ permissions: PermissionsSchema }).strict();
export const PermissionsPutSchema = PermissionsPutFields.extend({ revision: Revision }).strict();

export const VersionPatchFields = VersionInputSchema.extend({ revoke_by: CivilDateSchema })
  .partial()
  .strict();
export type VersionPatch = z.infer<typeof VersionPatchFields>;
export const VersionPatchSchema = withRevision(VersionPatchFields);

export const RotateFields = z
  .object({
    version: VersionInputSchema,
    previous: z
      .discriminatedUnion('action', [
        z.object({ action: z.literal('supersede'), revoke_by: CivilDateSchema }).strict(),
        z.object({ action: z.literal('revoked'), revoked_on: CivilDateSchema }).strict(),
      ])
      .optional()
      .describe('Required when a key is in service; omitted for a needs_version entry'),
  })
  .strict();
export type RotateInput = z.infer<typeof RotateFields>;
export const RotateSchema = RotateFields.extend({ revision: Revision }).strict();

export const RevokeFields = z.object({ revoked_on: CivilDateSchema }).strict();
export const RevokeSchema = RevokeFields.extend({ revision: Revision }).strict();
export const CloseFields = z
  .object({
    revoked_on: CivilDateSchema.optional().describe('Revokes the remaining versions at this date'),
  })
  .strict();
export const CloseSchema = CloseFields.extend({ revision: Revision }).strict();
export const RestoreFields = z.object({ new_name: requiredText(120).optional() }).strict();
export const RestoreSchema = RestoreFields.extend({ revision: Revision }).strict();

const PersonRefSchema = z.object({
  id: z.string(),
  display_name: z.string(),
  email: z.string().nullable(),
  status: z.enum(['active', 'left']),
});

export const VersionDtoSchema = z.object({
  id: z.string(),
  version_no: z.number(),
  state: z.enum(['current', 'superseded', 'revoked']),
  issued_on: z.string(),
  expires_on: z.string().nullable(),
  review_on: z.string().nullable(),
  no_expiry_reason: z.string().nullable(),
  vault_url: z.string().nullable(),
  key_hint: z.string().nullable(),
  revoke_by: z.string().nullable(),
  revoked_on: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type VersionDto = z.infer<typeof VersionDtoSchema>;

export const NEXT_ACTIONS = [
  'rotate',
  'update_version',
  'revoke_version',
  'close',
  'delete',
  'restore',
] as const;

export const CredentialDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: StatusSchema,
  days_left: z.number().nullable(),
  due_on: z.string().nullable(),
  revoke_pending: z.boolean().describe('A replaced key still works at its issuer'),
  unowned: z.boolean().describe('No owner, or the owner left'),
  project: TeamRefSchema,
  app: z.object({
    id: z.string(),
    slug: z.string(),
    label: z.string(),
    console_url: z.string().nullable(),
  }),
  team: TeamRefSchema,
  owner: PersonRefSchema.nullable(),
  backup_owner: PersonRefSchema.nullable(),
  kind: KindSchema,
  environment: EnvironmentSchema,
  usage_note: z.string(),
  alert_policy_id: z.string().nullable(),
  permissions: z.array(z.object({ permission: z.string(), level: LevelSchema })),
  current_version: VersionDtoSchema.nullable(),
  next_actions: z.array(z.enum(NEXT_ACTIONS)),
  ...Stamps,
});
export type CredentialDto = z.infer<typeof CredentialDtoSchema>;

const Flag = z.enum(['true', 'false']);
export const CredentialFilterFields = {
  status: StatusSchema.optional(),
  project: RefSchema.optional(),
  app: RefSchema.optional(),
  team: RefSchema.optional(),
  owner: RefSchema.optional(),
  environment: EnvironmentSchema.optional(),
  level: LevelSchema.optional().describe('Keys holding at least one permission of this level'),
  due_before: CivilDateSchema.optional(),
  due_after: CivilDateSchema.optional(),
  unowned: Flag.optional(),
  no_expiry: Flag.optional(),
  revoke_pending: Flag.optional(),
  search: optionalText(200).optional(),
};
export const CredentialFilterSchema = z.object(CredentialFilterFields).strict();
export type CredentialFilter = z.infer<typeof CredentialFilterSchema>;
export const CREDENTIAL_SORTS = ['due_on', '-due_on', 'name', '-name', '-updated_at'] as const;

// ---------------------------------------------------------------------------
// Alert policies, alerts, settings
// ---------------------------------------------------------------------------

export const ThresholdSchema = z
  .object({
    days: z.number().int().min(0).max(365),
    severity: SeveritySchema,
    notify: z.array(RecipientSchema).min(1).max(3),
  })
  .strict();
export type Threshold = z.infer<typeof ThresholdSchema>;
export const ThresholdsSchema = z
  .array(ThresholdSchema)
  .min(1)
  .max(10)
  .refine((list) => new Set(list.map((item) => item.days)).size === list.length, {
    message: 'duplicate_threshold',
  });
const RepeatDays = z.number().int().min(1).max(30);
export const PolicyCreateSchema = z
  .object({
    name: requiredText(120),
    thresholds: ThresholdsSchema,
    repeat_expired_days: RepeatDays.default(7),
    is_default: z.boolean().default(false),
  })
  .strict();
export const PolicyPatchFields = z
  .object({
    name: requiredText(120).optional(),
    thresholds: ThresholdsSchema.optional(),
    repeat_expired_days: RepeatDays.optional(),
    is_default: z.literal(true).optional(),
  })
  .strict();
export const PolicyPatchSchema = withRevision(PolicyPatchFields);
export const PolicyPreviewSchema = z
  .object({ thresholds: ThresholdsSchema.optional(), repeat_expired_days: RepeatDays.optional() })
  .strict();
export const PolicyDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  thresholds: z.array(ThresholdSchema),
  repeat_expired_days: z.number(),
  is_default: z.boolean(),
  credentials: z.number().describe('Active keys that follow this policy'),
  ...Stamps,
});
export type PolicyDto = z.infer<typeof PolicyDtoSchema>;
export const PolicyPreviewDtoSchema = z.object({
  alerts: z.number(),
  by_severity: z.object({ info: z.number(), warning: z.number(), critical: z.number() }),
  sample: z.array(z.object({ credential_id: z.string(), name: z.string(), threshold: z.number() })),
});

const TimeZone = z
  .string()
  .max(64)
  .refine(
    (value) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: value });
        return true;
      } catch {
        return false;
      }
    },
    { message: 'unknown_timezone' },
  );
export const AlertSettingsFields = z
  .object({
    alert_time: z
      .string()
      .regex(/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/, { message: 'invalid_time' })
      .optional(),
    timezone: TimeZone.optional(),
    digest_weekday: z.number().int().min(1).max(7).nullable().optional(),
  })
  .strict();
export const AlertSettingsPatchSchema = withRevision(AlertSettingsFields);
export const AlertSettingsDtoSchema = z.object({
  alert_time: z.string(),
  timezone: z.string(),
  digest_weekday: z.number().nullable(),
  revision: z.number(),
  updated_at: z.string(),
  last_tick_on: z.string().nullable(),
});
export type AlertSettingsDto = z.infer<typeof AlertSettingsDtoSchema>;

const CredentialBriefSchema = z.object({
  id: z.string(),
  name: z.string(),
  environment: z.string(),
  app: z.string(),
  project: z.string(),
  team: z.string(),
  owner: z.string().nullable(),
});
export const AlertDtoSchema = z.object({
  id: z.string(),
  kind: z.enum(['expiry', 'review', 'revoke']),
  threshold: z.number(),
  severity: SeveritySchema,
  state: z.enum(['open', 'acknowledged', 'resolved']),
  due_on: z.string(),
  days_left: z.number(),
  acknowledged_by: z.string().nullable(),
  version_no: z.number(),
  credential: CredentialBriefSchema,
  deliveries: z.object({ pending: z.number(), sent: z.number(), dead: z.number() }),
  created_at: z.string(),
  updated_at: z.string(),
});
export type AlertDto = z.infer<typeof AlertDtoSchema>;
export const AlertFilterFields = {
  state: z.enum(['open', 'acknowledged', 'resolved']).optional(),
  severity: SeveritySchema.optional(),
  team: RefSchema.optional(),
};

// ---------------------------------------------------------------------------
// Events, connectors, deliveries
// ---------------------------------------------------------------------------

export const EventDtoSchema = z.object({
  seq: z.number(),
  id: z.string(),
  type: z.enum(EVENT_TYPES),
  created_at: z.string(),
  data: z.record(z.string(), z.unknown()),
});
export type EventDto = z.infer<typeof EventDtoSchema>;
export const EventsPageSchema = z.object({
  items: z.array(EventDtoSchema),
  next_after: z.number(),
  feed_id: z.string(),
});
export const EventsQueryFields = {
  after: z.coerce.number().int().min(0).default(0),
  feed: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
};

const SecretEnv = z
  .string()
  .max(80)
  .regex(/^BLASON_SECRET_[A-Z0-9_]+(?<!_FILE)$/, {
    message: 'secret_env_must_name_a_BLASON_SECRET_variable_without_FILE',
  });
const Target = z.string().regex(/^[CGDUW][A-Z0-9]{5,20}$/, { message: 'invalid_slack_channel_id' });
export const ConnectorCreateSchema = z
  .object({
    name: requiredText(120),
    kind: z.literal('slack').default('slack'),
    enabled: z.boolean().default(false),
    secret_env: SecretEnv.default('BLASON_SECRET_SLACK'),
    target: Target.nullable().optional().describe('Channel used when a team has none'),
    team: RefSchema.nullable().optional().describe('Restricts the connector to one team'),
    min_severity: SeveritySchema.default('info'),
  })
  .strict();
export const ConnectorPatchFields = z
  .object({
    name: requiredText(120).optional(),
    enabled: z.boolean().optional(),
    secret_env: SecretEnv.optional(),
    target: Target.nullable().optional(),
    team: RefSchema.nullable().optional(),
    min_severity: SeveritySchema.optional(),
  })
  .strict();
export const ConnectorPatchSchema = withRevision(ConnectorPatchFields);
export const ConnectorTestSchema = z.object({ target: Target.optional() }).strict();
export const ConnectorDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.literal('slack'),
  enabled: z.boolean(),
  secret_env: z.string(),
  secret_present: z
    .boolean()
    .describe('The variable holds a value; the value itself is never shown'),
  target: z.string().nullable(),
  team: TeamRefSchema.nullable(),
  min_severity: SeveritySchema,
  ...Stamps,
});
export type ConnectorDto = z.infer<typeof ConnectorDtoSchema>;

export const DeliveryDtoSchema = z.object({
  id: z.string(),
  kind: z.enum(['alert', 'digest', 'test']),
  state: z.enum(['pending', 'sent', 'dead', 'cancelled']),
  target: z.string(),
  connector: z.object({ id: z.string(), name: z.string() }),
  alert_id: z.string().nullable(),
  credential: z.object({ id: z.string(), name: z.string() }).nullable(),
  message_id: z.string().nullable(),
  attempts: z.number(),
  next_attempt_at: z.string(),
  last_error_code: z.string().nullable(),
  sent_at: z.string().nullable(),
  created_at: z.string(),
});
export type DeliveryDto = z.infer<typeof DeliveryDtoSchema>;

// ---------------------------------------------------------------------------
// Summary, search, diagnostics
// ---------------------------------------------------------------------------

const Counts = z.object({
  total: z.number(),
  needs_version: z.number(),
  expired: z.number(),
  critical: z.number(),
  expiring: z.number(),
  no_expiry: z.number(),
  valid: z.number(),
});
export type StatusCounts = z.infer<typeof Counts>;
export const SummaryDtoSchema = z.object({
  today: z.string(),
  counts: Counts,
  unowned: z.number(),
  revoke_pending: z.number(),
  open_alerts: z.number(),
  dead_deliveries: z.number(),
  pending_proposals: z.number(),
  by_team: z.array(z.object({ slug: z.string(), name: z.string(), counts: Counts })),
  by_project: z.array(z.object({ slug: z.string(), name: z.string(), counts: Counts })),
});
export type SummaryDto = z.infer<typeof SummaryDtoSchema>;

export const SearchDtoSchema = z.object({
  credentials: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      status: StatusSchema,
      environment: z.string(),
      app: z.string(),
      project: z.string(),
      team: z.string(),
      due_on: z.string().nullable(),
      days_left: z.number().nullable(),
    }),
  ),
  projects: z.array(TeamRefSchema),
  teams: z.array(TeamRefSchema),
  people: z.array(
    z.object({ id: z.string(), display_name: z.string(), email: z.string().nullable() }),
  ),
  apps: z.array(z.object({ id: z.string(), slug: z.string(), label: z.string() })),
});
export type SearchDto = z.infer<typeof SearchDtoSchema>;

export const DiagnosticsDtoSchema = z.object({
  ran_at: z.string(),
  status: z.enum(['ok', 'warning', 'failed']),
  checks: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      status: z.enum(['ok', 'warning', 'failed']),
      detail: z.string(),
      action: z.string().nullable(),
    }),
  ),
});
export type DiagnosticsDto = z.infer<typeof DiagnosticsDtoSchema>;

// ---------------------------------------------------------------------------
// Audit, backups, imports, MCP
// ---------------------------------------------------------------------------

export const AuditDtoSchema = z.object({
  id: z.string(),
  entity_type: z.string(),
  entity_id: z.string(),
  action: z.string(),
  at_utc: z.string(),
  source: z.enum(['api', 'mcp', 'import', 'system']),
  actor: z.string(),
  before: z.unknown(),
  after: z.unknown(),
});
export type AuditDto = z.infer<typeof AuditDtoSchema>;

export const BackupDtoSchema = z.object({
  id: z.string(),
  reason: z.enum(['manual', 'pre_import', 'pre_restore']),
  created_at: z.string(),
  sha256: z.string(),
  size_bytes: z.number(),
  schema_version: z.number(),
});
export type BackupDto = z.infer<typeof BackupDtoSchema>;

export const IMPORT_COLUMNS = [
  'name',
  'project',
  'app',
  'team',
  'owner',
  'backup_owner',
  'kind',
  'environment',
  'usage_note',
  'permissions',
  'issued_on',
  'expires_on',
  'review_on',
  'no_expiry_reason',
  'vault_url',
  'key_hint',
] as const;
export type ImportColumn = (typeof IMPORT_COLUMNS)[number];
const ColumnIndex = z.number().int().min(0).max(99);
export const ImportMappingSchema = z
  .object({
    sheet: z.string().max(100).optional(),
    columns: z.partialRecord(z.enum(IMPORT_COLUMNS), ColumnIndex),
    create_missing: z
      .boolean()
      .default(false)
      .describe('Creates the unknown teams, projects and applications named in the file'),
  })
  .strict();
export type ImportMapping = z.infer<typeof ImportMappingSchema>;
export const ImportUploadDtoSchema = z.object({
  import_id: z.string(),
  expires_at: z.string(),
  sheets: z.array(
    z.object({
      name: z.string(),
      headers: z.array(z.string()),
      sample_rows: z.array(z.array(z.string())),
      rows: z.number(),
    }),
  ),
  suggested_mapping: z.partialRecord(z.enum(IMPORT_COLUMNS), z.number()),
});
export type ImportUploadDto = z.infer<typeof ImportUploadDtoSchema>;
export const ImportPreviewDtoSchema = z.object({
  import_id: z.string(),
  status: z.enum(['uploaded', 'preview', 'applied', 'cancelled', 'expired']),
  counts: z.object({ create: z.number(), skip: z.number(), invalid: z.number() }),
  new_entries: z.object({
    teams: z.array(z.string()),
    projects: z.array(z.string()),
    apps: z.array(z.string()),
  }),
  rows: z.array(
    z.object({
      row_number: z.number(),
      name: z.string(),
      action: z.enum(['create', 'skip', 'invalid']),
      errors: z.record(z.string(), z.array(z.string())),
    }),
  ),
});
export type ImportPreviewDto = z.infer<typeof ImportPreviewDtoSchema>;

export const MCP_PERMISSIONS = [
  'read_enabled',
  'exports_enabled',
  'directory_enabled',
  'credentials_enabled',
  'rotation_enabled',
  'alerts_enabled',
  'assistant_approval',
] as const;
export type McpPermission = (typeof MCP_PERMISSIONS)[number];
const Switches = Object.fromEntries(MCP_PERMISSIONS.map((key) => [key, z.boolean()])) as Record<
  McpPermission,
  z.ZodBoolean
>;
export const McpPolicyPatchSchema = z
  .object(Switches)
  .partial()
  .strict()
  .refine((value) => Object.keys(value).length > 0, EMPTY);
export const McpPolicyDtoSchema = z.object({ ...Switches, updated_at: z.string() });
export type McpPolicyDto = z.infer<typeof McpPolicyDtoSchema>;

export const ProposalItemDtoSchema = z.object({
  item_no: z.number(),
  operation: z.string(),
  state: z.enum(['pending', 'applied', 'rejected', 'stale']),
  target_id: z.string().nullable(),
  depends_on: z.array(z.number()),
  before: z.unknown(),
  after: z.unknown(),
  result: z.unknown().nullable(),
});
export const ProposalDtoSchema = z.object({
  id: z.string(),
  tool: z.string(),
  summary: z.string(),
  state: z.enum(['pending', 'applied', 'rejected', 'expired']),
  expires_at: z.string(),
  created_at: z.string(),
  items: z.array(ProposalItemDtoSchema),
});
export type ProposalDto = z.infer<typeof ProposalDtoSchema>;
/** Answer that a person gave in the client that runs the AI. */
export const AssistantDecisionSchema = z
  .object({
    proposal_id: Uuid,
    decision: z.enum(['approve', 'reject']),
    items: z.array(z.number().int().min(1).max(50)).min(1).max(50).optional(),
    client: z.string().trim().min(1).max(80),
  })
  .strict();
export type AssistantDecision = z.infer<typeof AssistantDecisionSchema>;
export const ApproveSchema = z
  .object({
    items: z
      .array(z.number().int().min(1).max(50))
      .min(1)
      .max(50)
      .optional()
      .describe('Lines to apply; every other line is rejected. All of them by default'),
  })
  .strict();

// ---------------------------------------------------------------------------
// Generic envelopes
// ---------------------------------------------------------------------------

export const PageQueryFields = {
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(50),
};
export const PageInputSchema = z.object(PageQueryFields).strict();
export const IdParamsSchema = z.object({ id: Uuid }).strict();

export type Page<T> = { items: T[]; page: number; page_size: number; total: number };
export const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), page: z.number(), page_size: z.number(), total: z.number() });

export const ErrorBodySchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    fields: z.record(z.string(), z.array(z.string())),
  }),
});
export type ErrorBody = z.infer<typeof ErrorBodySchema>;
