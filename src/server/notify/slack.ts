import type { CivilDate, Severity } from '../../shared/schemas';
import { type EgressResponse, postJson, type Transport } from '../http/egress';

const API = 'https://slack.com/api';

export type SlackMessage = { text: string; blocks: unknown[] };

/** Slack turns `<!channel>` or `<@U1>` into a mention: typed text never may. */
export function escapeSlack(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

const longDate = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeZone: 'UTC' });
export const frenchDate = (date: CivilDate): string =>
  longDate.format(new Date(`${date}T00:00:00Z`));

const SEVERITY_LABEL: Record<Severity, string> = {
  critical: 'Critique',
  warning: 'Attention',
  info: 'Information',
};
export const ENVIRONMENT_LABEL: Record<string, string> = {
  production: 'production',
  staging: 'préproduction',
  development: 'développement',
  shared: 'partagé',
};
const LEVEL_LABEL: Record<string, string> = {
  read: 'lecture',
  write: 'écriture',
  admin: 'administration',
};

const days = (n: number): string => `${n} jour${n > 1 ? 's' : ''}`;

function when(left: number): string {
  if (left < 0) return `depuis ${days(-left)}`;
  if (left === 0) return 'aujourd’hui';
  return `dans ${days(left)}`;
}

type Person = { name: string; slack: string | null } | null;

export type AlertMessage = {
  kind: 'expiry' | 'review' | 'revoke';
  severity: Severity;
  days_left: number;
  due_on: CivilDate;
  credential_id: string;
  name: string;
  app: string;
  environment: string;
  project: string;
  team: string;
  owner: Person;
  backup: Person;
  permissions: { permission: string; level: string }[];
};

function headline(alert: AlertMessage): string {
  const { kind, days_left: left } = alert;
  if (kind === 'expiry') {
    return left < 0 ? `une clé est expirée ${when(left)}` : `une clé expire ${when(left)}`;
  }
  if (kind === 'review') {
    return left < 0
      ? `la revue d’une clé sans expiration est en retard ${when(left)}`
      : `une clé sans expiration est à revoir ${when(left)}`;
  }
  return left < 0
    ? `une ancienne clé devait être révoquée ${when(left)}`
    : `une ancienne clé est à révoquer ${when(left)}`;
}

const DUE_LABEL = {
  expiry: ['Expire le', 'Expirée le'],
  review: ['À revoir le', 'À revoir depuis le'],
  revoke: ['À révoquer avant le', 'À révoquer depuis le'],
} as const;

const mention = (person: Person): string =>
  person === null ? 'personne' : person.slack ? `<@${person.slack}>` : escapeSlack(person.name);

const where = (alert: AlertMessage): string =>
  [alert.name, alert.app, ENVIRONMENT_LABEL[alert.environment] ?? alert.environment]
    .map(escapeSlack)
    .join(', ');

function link(publicUrl: string | null, id: string, label: string): string {
  return publicUrl ? `<${publicUrl}/credentials/${id}|${label}>` : label;
}

function section(text: string): unknown {
  return { type: 'section', text: { type: 'mrkdwn', text, verbatim: true } };
}

/** `publicUrl` is null for a loopback address: the link would only work on one computer. */
export function formatAlert(alert: AlertMessage, publicUrl: string | null): SlackMessage {
  const title = `${SEVERITY_LABEL[alert.severity]} : ${headline(alert)}`;
  const lines = [
    where(alert),
    `Projet : ${escapeSlack(alert.project)} · Équipe : ${escapeSlack(alert.team)}`,
    `Responsable : ${mention(alert.owner)}${alert.backup ? ` · Remplaçant : ${mention(alert.backup)}` : ''}`,
    `${DUE_LABEL[alert.kind][alert.days_left < 0 ? 1 : 0]} ${frenchDate(alert.due_on)}`,
    `Permissions : ${clip(
      alert.permissions
        .map((item) => `${escapeSlack(item.permission)} (${LEVEL_LABEL[item.level] ?? item.level})`)
        .join(', '),
      600,
    )}`,
    ...(publicUrl ? [link(publicUrl, alert.credential_id, 'Ouvrir la fiche')] : []),
  ];
  return {
    text: `${title}\n${lines.join('\n')}`,
    blocks: [section(`*${title}*\n${lines.join('\n')}`)],
  };
}

/** Cuts between list items, so an escaped character is never split. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, text.lastIndexOf(', ', max))}…`;
}

/** Slack accepts 3,000 characters per section and 50 blocks per message. */
function sections(title: string, lines: string[]): SlackMessage {
  const blocks: unknown[] = [section(`*${title}*`)];
  let chunk = '';
  let shown = 0;
  for (const line of lines) {
    if (chunk && chunk.length + line.length + 1 > 2900) {
      blocks.push(section(chunk));
      chunk = '';
      if (blocks.length >= 45) break;
    }
    chunk += `${chunk ? '\n' : ''}${line}`;
    shown += 1;
  }
  if (chunk) blocks.push(section(chunk));
  const hidden = lines.length - shown;
  if (hidden > 0) blocks.push(section(`… et ${hidden} autres dans BLASON`));
  return { text: `${title}\n${lines.slice(0, 20).join('\n')}`, blocks };
}

export function formatGroup(alerts: AlertMessage[], publicUrl: string | null): SlackMessage {
  const critical = alerts.filter((alert) => alert.severity === 'critical').length;
  const title = `${alerts.length} clés demandent une action${critical ? `, dont ${critical} critiques` : ''}`;
  const lines = [...alerts]
    .sort((a, b) => a.days_left - b.days_left)
    .map(
      (alert) =>
        `• ${link(publicUrl, alert.credential_id, where(alert))} : ${headline(alert)}, responsable ${mention(alert.owner)}`,
    );
  return sections(title, lines);
}

export type DigestEntry = { name: string; app: string; environment: string; days_left: number };
export type DigestMessage = {
  date: CivilDate;
  teams: string[];
  total: number;
  /** Keys without a key in service, expired, or due within 30 days. */
  attention: DigestEntry[];
  revoke_pending: number;
  unowned: number;
};

/** Sent every week even when there is nothing to do: its absence reveals a failure. */
export function formatDigest(digest: DigestMessage): SlackMessage {
  const scope =
    digest.teams.length > 0 ? digest.teams.map(escapeSlack).join(', ') : 'toutes les équipes';
  const lines = [
    `${digest.total} clé${digest.total > 1 ? 's' : ''} suivie${digest.total > 1 ? 's' : ''} pour ${scope}`,
    ...(digest.attention.length === 0
      ? ['Aucune clé n’expire dans les 30 jours']
      : digest.attention.map((entry) => {
          const name = [
            entry.name,
            entry.app,
            ENVIRONMENT_LABEL[entry.environment] ?? entry.environment,
          ]
            .map(escapeSlack)
            .join(', ');
          return `• ${name} : ${entry.days_left < 0 ? 'en retard' : 'échéance'} ${when(entry.days_left)}`;
        })),
    ...(digest.revoke_pending > 0
      ? [`Anciennes clés encore actives : ${digest.revoke_pending}`]
      : []),
    ...(digest.unowned > 0 ? [`Clés sans responsable : ${digest.unowned}`] : []),
  ];
  return sections(`Résumé de la semaine du ${frenchDate(digest.date)}`, lines);
}

export function formatTest(): SlackMessage {
  const text = 'Message d’essai de BLASON : ce canal recevra les alertes sur les clés API.';
  return { text, blocks: [section(text)] };
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

export type SendOutcome =
  | { kind: 'sent' }
  | { kind: 'wait'; seconds: number; code: string }
  | { kind: 'retry'; code: string }
  /** `scope` tells whether the token or only this channel is at fault. */
  | { kind: 'dead'; code: string; scope: 'connector' | 'target' };

const TOKEN_ERRORS = new Set([
  'invalid_auth',
  'not_authed',
  'token_revoked',
  'token_expired',
  'account_inactive',
  'missing_scope',
  'no_permission',
  'org_login_required',
  'ekm_access_denied',
  'not_allowed_token_type',
]);
const TRANSIENT_ERRORS = new Set([
  'internal_error',
  'fatal_error',
  'service_unavailable',
  'request_timeout',
  'team_added_to_org',
]);

/** Slack may answer 200 with `ok: false`: only `ok: true` counts as sent. */
export function readOutcome({ status, retryAfter, json }: EgressResponse): SendOutcome {
  const body = (json ?? {}) as { ok?: unknown; error?: unknown };
  const code =
    typeof body.error === 'string' && /^[a-z_]{1,60}$/.test(body.error)
      ? body.error
      : `http_${status}`;
  if (status === 429 || code === 'ratelimited' || code === 'rate_limited') {
    return { kind: 'wait', seconds: Math.min(retryAfter ?? 30, 3600), code: 'ratelimited' };
  }
  if (status >= 500) return { kind: 'retry', code: `http_${status}` };
  if (status === 200 && body.ok === true) return { kind: 'sent' };
  // Not a Slack answer (captive portal, proxy page): the network is at fault.
  if (status === 200 && body.ok !== false) return { kind: 'retry', code: 'unexpected_answer' };
  if (TRANSIENT_ERRORS.has(code)) return { kind: 'retry', code };
  return { kind: 'dead', code, scope: TOKEN_ERRORS.has(code) ? 'connector' : 'target' };
}

export async function sendSlack(
  transport: Transport,
  token: string,
  target: string,
  message: SlackMessage,
): Promise<SendOutcome> {
  return readOutcome(
    await postJson(transport, `${API}/chat.postMessage`, token, {
      channel: target,
      text: message.text,
      blocks: message.blocks,
      parse: 'none',
      link_names: false,
      unfurl_links: false,
      unfurl_media: false,
    }),
  );
}

/** Asks Slack whether the token is accepted; sends no message. */
export async function testSlackToken(transport: Transport, token: string): Promise<SendOutcome> {
  return readOutcome(await postJson(transport, `${API}/auth.test`, token, {}));
}
