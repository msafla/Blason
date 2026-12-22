import type { CredentialDto, CredentialFilter } from '../../shared/schemas';
import { addDays } from '../domain/civil-date';
import { listCredentials } from '../domain/credentials';
import type { Runtime } from '../runtime';

function everything(rt: Runtime, filter: CredentialFilter): CredentialDto[] {
  const items: CredentialDto[] = [];
  for (let page = 1; ; page += 1) {
    const part = listCredentials(rt, filter, { page, page_size: 500 });
    items.push(...part.items);
    if (part.items.length === 0 || items.length >= part.total) return items;
  }
}

/** A cell that a spreadsheet would run as a formula starts with a quote instead. */
function cell(value: string | number | null): string {
  const text = value === null ? '' : String(value);
  const risky = typeof value === 'string' && /^[\s]*[=+\-@]|^[\t\r\n]/.test(text);
  return `"${(risky ? `'${text}` : text).replaceAll('"', '""')}"`;
}

type Column = [header: string, value: (item: CredentialDto) => string | number | null];

/** The first columns have the names that the import reads back. */
const COLUMNS: Column[] = [
  ['name', (item) => item.name],
  ['project', (item) => item.project.slug],
  ['app', (item) => item.app.slug],
  ['team', (item) => item.team.slug],
  ['owner', (item) => item.owner?.email ?? item.owner?.display_name ?? null],
  ['backup_owner', (item) => item.backup_owner?.email ?? item.backup_owner?.display_name ?? null],
  ['kind', (item) => item.kind],
  ['environment', (item) => item.environment],
  ['usage_note', (item) => item.usage_note],
  [
    'permissions',
    (item) => item.permissions.map(({ permission, level }) => `${permission}:${level}`).join('|'),
  ],
  ['issued_on', (item) => item.current_version?.issued_on ?? null],
  ['expires_on', (item) => item.current_version?.expires_on ?? null],
  ['review_on', (item) => item.current_version?.review_on ?? null],
  ['no_expiry_reason', (item) => item.current_version?.no_expiry_reason ?? null],
  ['vault_url', (item) => item.current_version?.vault_url ?? null],
  ['key_hint', (item) => item.current_version?.key_hint ?? null],
  ['id', (item) => item.id],
  ['status', (item) => item.status],
  ['days_left', (item) => item.days_left],
  ['revoke_pending', (item) => (item.revoke_pending ? 'oui' : 'non')],
];

export function buildCsv(rt: Runtime, filter: CredentialFilter): string {
  const lines = everything(rt, filter).map((item) =>
    COLUMNS.map(([, value]) => cell(value(item))).join(';'),
  );
  return `\uFEFF${[COLUMNS.map(([header]) => cell(header)).join(';'), ...lines].join('\r\n')}\r\n`;
}

const escapeIcs = (value: string): string =>
  value.replace(/[\\;,]/g, (char) => `\\${char}`).replace(/\r?\n/g, '\\n');

/** RFC 5545: lines of 75 bytes at most, never cut inside a character. */
function foldLine(line: string): string {
  let out = '';
  let size = 0;
  for (const char of line) {
    const bytes = Buffer.byteLength(char, 'utf8');
    if (size + bytes > 74) {
      out += '\r\n ';
      size = 1;
    }
    out += char;
    size += bytes;
  }
  return out;
}

export function buildCalendar(rt: Runtime, filter: CredentialFilter): string {
  const stamp = `${rt.clock.nowUtc().slice(0, 19).replace(/[-:]/g, '')}Z`;
  const compact = (date: string) => date.replaceAll('-', '');
  const events = everything(rt, filter).flatMap((item) => {
    const version = item.current_version;
    if (!version || !item.due_on || item.status === 'closed' || item.status === 'deleted')
      return [];
    const what = version.expires_on ? 'Expire' : 'À revoir';
    return [
      'BEGIN:VEVENT',
      `UID:${version.id}@blason`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${compact(item.due_on)}`,
      `DTEND;VALUE=DATE:${compact(addDays(item.due_on, 1))}`,
      `SUMMARY:${escapeIcs(`${what} : ${item.name} (${item.app.label}, ${item.environment})`)}`,
      `DESCRIPTION:${escapeIcs(`Projet : ${item.project.name}\nÉquipe : ${item.team.name}\nResponsable : ${item.owner?.display_name ?? 'personne'}`)}`,
      'TRANSP:TRANSPARENT',
      'END:VEVENT',
    ];
  });
  return `${[
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//BLASON//FR',
    'CALSCALE:GREGORIAN',
    'X-WR-CALNAME:Échéances des clés API',
    ...events,
    'END:VCALENDAR',
  ]
    .map(foldLine)
    .join('\r\n')}\r\n`;
}
