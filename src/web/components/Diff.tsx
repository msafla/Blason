import {
  ENVIRONMENT_LABELS,
  FIELD_LABELS,
  formatDay,
  KIND_LABELS,
  LEVEL_LABELS,
  STATUS_LABELS,
} from '../lib/format';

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

/** What a change does: one line per field, before and after. */
export function Diff({ before, after }: { before: unknown; after: unknown }) {
  const old = (before ?? {}) as Row;
  const next = (after ?? {}) as Row;
  // A field that only `before` has names the entry, it does not change.
  const names = Object.keys(after ? next : old).filter((name) => {
    if (HIDDEN.has(name)) return false;
    if (before) return true;
    return !DEDUCED.has(name) && next[name] !== null && next[name] !== '';
  });
  if (names.length === 0) return null;
  return (
    <table className="w-full table-fixed text-sm">
      <thead>
        <tr className="text-left text-quiet">
          <th scope="col" className="w-1/4 py-1 pr-3 font-normal">
            Champ
          </th>
          {before ? (
            <th scope="col" className="py-1 pr-3 font-normal">
              Avant
            </th>
          ) : null}
          <th scope="col" className="py-1 font-normal">
            {before ? 'Après' : 'Valeur'}
          </th>
        </tr>
      </thead>
      <tbody>
        {names.map((name) => (
          <tr key={name} className="border-t align-top">
            <th scope="row" className="py-1.5 pr-3 text-left font-normal">
              {FIELD_LABELS[name] ?? name}
            </th>
            {before ? (
              <td className="py-1.5 pr-3 break-words text-quiet">{words(name, old[name])}</td>
            ) : null}
            <td className="py-1.5 break-words">{words(name, next[name])}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
