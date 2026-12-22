import {
  ENVIRONMENT_LABELS,
  FIELD_LABELS,
  formatDay,
  KIND_LABELS,
  LEVEL_LABELS,
  OPERATION_LABELS,
  STATUS_LABELS,
} from './labels';
import type { ProposalDto } from './schemas';

type Row = Record<string, unknown>;
const HIDDEN = new Set([
  'id',
  'revision',
  'created_at',
  'updated_at',
  'next_actions',
  'credentials',
  'last_tick_on',
]);

/** Deduced from the dates and the owner: they add nothing to the reading of a new entry. */
const DEDUCED = new Set(['status', 'days_left', 'due_on', 'revoke_pending', 'unowned']);
const INNER = new Set([...HIDDEN, 'state', 'version_no']);
const WORDS: Record<string, string> = { active: 'Actif', archived: 'Archivé', left: 'Parti' };

/** Turns a value of the API into words. */
function words(name: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return 'vide';
  if (typeof value === 'boolean') return value ? 'oui' : 'non';
  if (Array.isArray(value)) {
    return value
      .map((item: Row) => {
        if ('permission' in item)
          return `${item.permission} (${LEVEL_LABELS[String(item.level)]?.toLowerCase()})`;
        if ('days' in item) return `J-${item.days}`;
        return typeof item === 'object' ? JSON.stringify(item) : String(item);
      })
      .join(', ');
  }
  if (typeof value === 'object') {
    const item = value as Row;
    const label = item.name ?? item.display_name ?? item.label;
    if (label) return String(label);
    return Object.entries(item)
      .filter(([key, inner]) => !INNER.has(key) && inner !== null)
      .map(([key, inner]) => `${FIELD_LABELS[key] ?? key} : ${words(key, inner)}`)
      .join(' · ');
  }
  const text = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return formatDay(text);
  if (name === 'environment') return ENVIRONMENT_LABELS[text] ?? text;
  if (name === 'kind') return KIND_LABELS[text] ?? text;
  if (name === 'status')
    return STATUS_LABELS[text as keyof typeof STATUS_LABELS] ?? WORDS[text] ?? text;
  return text;
}

export type Change = { name: string; label: string; before: string; after: string };

/** What a change does, field by field, in words. */
export function changesOf(before: unknown, after: unknown): Change[] {
  const old = (before ?? {}) as Row;
  const next = (after ?? {}) as Row;
  // A field that only `before` has names the entry, it does not change.
  return Object.keys(after ? next : old)
    .filter((name) => {
      if (HIDDEN.has(name)) return false;
      if (before) return true;
      return !DEDUCED.has(name) && next[name] !== null && next[name] !== '';
    })
    .map((name) => ({
      name,
      label: FIELD_LABELS[name] ?? name,
      before: words(name, old[name]),
      after: words(name, next[name]),
    }));
}

export const operationText = (name: string): string =>
  (OPERATION_LABELS as Record<string, string>)[name] ?? name;

/** The existing entry that a line changes. */
export function targetOf(before: unknown): string | null {
  const entry = (before ?? {}) as Row;
  const name = entry.name ?? entry.display_name ?? entry.label;
  return typeof name === 'string' ? name : null;
}

/** Plain text of one line: its title, then one row per field. */
export function lineText(item: ProposalDto['items'][number]): string {
  const target = targetOf(item.before);
  const needs = item.depends_on.length > 0 ? ` (dépend de ${item.depends_on.join(', ')})` : '';
  return [
    `${item.item_no}. ${operationText(item.operation)}${target ? ` : ${target}` : ''}${needs}`,
    ...changesOf(item.before, item.after).map(
      ({ label, before, after }) => `   ${label} : ${item.before ? `${before} → ${after}` : after}`,
    ),
  ].join('\n');
}

/** Lines of several proposals, numbered in one sequence. */
export function numberedLines(proposals: ProposalDto[]): ProposalDto['items'] {
  let first = 0;
  return proposals.flatMap((proposal) => {
    const offset = first;
    first += proposal.items.length;
    return proposal.items.map((item) => ({
      ...item,
      item_no: item.item_no + offset,
      depends_on: item.depends_on.map((no) => no + offset),
    }));
  });
}

export const proposalText = (proposal: ProposalDto): string =>
  proposal.items.map(lineText).join('\n\n');
