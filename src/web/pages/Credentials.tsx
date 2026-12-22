import { CalendarDays, Download } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { type CredentialDto, ENVIRONMENTS, LEVELS, type Page } from '../../shared/schemas';
import { detectSecret } from '../../shared/secret-guard';
import { useDirectory } from '../components/CredentialFields';
import { Empty, ErrorLine, PageHeader, Pager, StatusBadge } from '../components/kit';
import { queryString } from '../lib/api';
import {
  dueText,
  ENVIRONMENT_LABELS,
  errorText,
  formatDay,
  LEVEL_LABELS,
  plural,
  STATUS_LABELS,
} from '../lib/format';
import { useResource } from '../lib/hooks';

const SIZE = 50;
const FILTERS = [
  'search',
  'status',
  'app',
  'project',
  'team',
  'owner',
  'environment',
  'level',
  'due_before',
  'due_after',
  'unowned',
  'no_expiry',
  'revoke_pending',
];

/** The whole register. The address holds the filters, so a view can be shared. */
export function Credentials() {
  const [params, setParams] = useSearchParams();
  const directory = useDirectory();
  const filters = Object.fromEntries(
    FILTERS.map((name) => [name, params.get(name) ?? '']).filter(([, value]) => value !== ''),
  );
  const page = Number(params.get('page')) || 1;
  const sort = params.get('sort') ?? 'due_on';
  const { data, error } = useResource<Page<CredentialDto>>('/credentials', {
    ...filters,
    page,
    page_size: SIZE,
    sort,
  });

  const update = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params);
    next.delete('page');
    for (const [name, value] of Object.entries(changes)) {
      if (value) next.set(name, value);
      else next.delete(name);
    }
    setParams(next);
  };
  const select = (name: string, label: string, options: (readonly [string, string])[]) => (
    <label className="text-sm">
      <span className="mb-1 block text-quiet">{label}</span>
      <select
        className="select w-full"
        value={params.get(name) ?? ''}
        onChange={(event) => update({ [name]: event.target.value })}
      >
        <option value="">Tous</option>
        {options.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
  const flag = (name: string, label: string) => (
    <label className="flex items-center gap-2 text-sm">
      <input
        type="checkbox"
        className="size-4 accent-brand"
        checked={params.get(name) === 'true'}
        onChange={(event) => update({ [name]: event.target.checked ? 'true' : '' })}
      />
      {label}
    </label>
  );
  const heading = (name: string, label: string) => {
    const direction = sort === name ? 'ascending' : sort === `-${name}` ? 'descending' : 'none';
    return (
      <TableHead aria-sort={direction}>
        <button
          type="button"
          className="font-semibold"
          onClick={() => update({ sort: sort === name ? `-${name}` : name })}
        >
          {label} {direction === 'none' ? '' : direction === 'ascending' ? '↑' : '↓'}
        </button>
      </TableHead>
    );
  };
  const exported = queryString(filters);
  return (
    <>
      <PageHeader title="Clés" lead={data ? plural(data.total, 'fiche') : undefined}>
        <Button asChild variant="outline">
          <a href={`/api/v1/exports/credentials.csv${exported}`} download>
            <Download aria-hidden="true" />
            CSV
          </a>
        </Button>
        <Button asChild variant="outline">
          <a href={`/api/v1/exports/calendar.ics${exported}`} download>
            <CalendarDays aria-hidden="true" />
            Calendrier
          </a>
        </Button>
      </PageHeader>
      <section aria-label="Filtres" className="panel space-y-4 p-4">
        <SearchBox value={params.get('search') ?? ''} onSearch={(search) => update({ search })} />
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {select('status', 'Statut', Object.entries(STATUS_LABELS))}
          {select(
            'app',
            'Application',
            directory.apps.items.map((item) => [item.slug, item.label]),
          )}
          {select(
            'project',
            'Projet',
            directory.projects.items.map((item) => [item.slug, item.name]),
          )}
          {select(
            'team',
            'Équipe',
            directory.teams.items.map((item) => [item.slug, item.name]),
          )}
          {select(
            'owner',
            'Responsable',
            directory.people.items.map((item) => [item.id, item.display_name]),
          )}
          {select(
            'environment',
            'Environnement',
            ENVIRONMENTS.map((item) => [item, ENVIRONMENT_LABELS[item] as string]),
          )}
          {select(
            'level',
            'Permission',
            LEVELS.map((item) => [item, LEVEL_LABELS[item] as string]),
          )}
          <label className="text-sm" htmlFor="due-before">
            <span className="mb-1 block text-quiet">Échéance avant le</span>
            <Input
              id="due-before"
              type="date"
              value={params.get('due_before') ?? ''}
              onChange={(event) => update({ due_before: event.target.value })}
            />
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          {flag('unowned', 'Sans responsable')}
          {flag('no_expiry', 'Sans expiration')}
          {flag('revoke_pending', 'Ancienne clé à révoquer')}
          {Object.keys(filters).length > 0 ? (
            <Button size="sm" variant="ghost" onClick={() => setParams({})}>
              Effacer les filtres
            </Button>
          ) : null}
        </div>
      </section>
      <ErrorLine>{error}</ErrorLine>
      {data ? (
        <section aria-label="Résultats" className="panel">
          {data.items.length === 0 ? (
            <Empty title="Aucune clé ne correspond">
              Retirez un filtre, ou cherchez un autre nom.
            </Empty>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Statut</TableHead>
                  {heading('name', 'Clé')}
                  <TableHead>Application</TableHead>
                  <TableHead>Projet</TableHead>
                  <TableHead>Équipe</TableHead>
                  <TableHead>Responsable</TableHead>
                  {heading('due_on', 'Échéance')}
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.items.map((key) => (
                  <TableRow key={key.id}>
                    <TableCell>
                      <StatusBadge status={key.status} />
                    </TableCell>
                    <TableCell className="whitespace-normal">
                      <Link
                        className="font-semibold hover:text-brand hover:underline"
                        to={`/credentials/${key.id}`}
                      >
                        {key.name}
                      </Link>
                      <span className="block text-quiet">
                        {ENVIRONMENT_LABELS[key.environment]}
                      </span>
                    </TableCell>
                    <TableCell>{key.app.label}</TableCell>
                    <TableCell>{key.project.name}</TableCell>
                    <TableCell>{key.team.name}</TableCell>
                    <TableCell>
                      {key.unowned ? (
                        <span className="text-danger">Personne</span>
                      ) : (
                        key.owner?.display_name
                      )}
                    </TableCell>
                    <TableCell>
                      {key.due_on ? formatDay(key.due_on) : 'Aucune'}
                      <span className="block text-quiet">{dueText(key)}</span>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <Pager
            page={page}
            size={SIZE}
            total={data.total}
            onPage={(next) => {
              const search = new URLSearchParams(params);
              search.set('page', String(next));
              setParams(search);
            }}
          />
        </section>
      ) : null}
    </>
  );
}

/** The search ends up in the address: a pasted key must not. */
function SearchBox({ value, onSearch }: { value: string; onSearch: (text: string) => void }) {
  const [text, setText] = useState(value);
  const [error, setError] = useState<string | undefined>();
  useEffect(() => setText(value), [value]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found = detectSecret(text);
    setError(found ? errorText('secret_detected') : undefined);
    if (found) setText('');
    else onSearch(text.trim());
  };
  return (
    <form onSubmit={submit} className="space-y-2">
      <div className="flex gap-2">
        <Input
          type="search"
          aria-label="Chercher dans les clés"
          placeholder="Nom, projet, application, usage"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <Button type="submit">Chercher</Button>
      </div>
      {error ? <ErrorLine>{error}</ErrorLine> : null}
    </form>
  );
}
