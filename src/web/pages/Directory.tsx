import { Pencil, Plus } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { AppDto, Page, PersonDto, ProjectDto, TeamDto } from '../../shared/schemas';
import { DirectoryDialog, type Entry, type Kind, nameOf } from '../components/DirectoryForm';
import { Empty, ErrorLine, PageHeader, Pager, Section } from '../components/kit';
import { api } from '../lib/api';
import { useAction, useResource } from '../lib/hooks';
import { useSession } from '../lib/session';

const SIZE = 50;

export function ProjectsPage() {
  return (
    <>
      <PageHeader
        title="Projets"
        lead="Ce que les clés servent, et les applications qui les émettent."
      />
      <DirectoryList<ProjectDto>
        kind="projects"
        title="Projets"
        create="Nouveau projet"
        filter={(entry) => `project=${entry.slug}`}
        columns={[
          ['Équipe', (entry) => entry.team.name],
          ['Description', (entry) => entry.description],
        ]}
      />
      <DirectoryList<AppDto>
        kind="apps"
        title="Applications émettrices"
        create="Nouvelle application"
        filter={(entry) => `app=${entry.slug}`}
        columns={[
          [
            'Durée habituelle',
            (entry) => (entry.default_lifetime_days ? `${entry.default_lifetime_days} jours` : ''),
          ],
          [
            'Page des clés',
            (entry) =>
              entry.console_url ? (
                <a
                  className="link"
                  href={entry.console_url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Ouvrir
                </a>
              ) : null,
          ],
        ]}
      />
    </>
  );
}

export function TeamsPage() {
  return (
    <>
      <PageHeader title="Équipes" lead="Qui répond de chaque clé, et où BLASON écrit." />
      <DirectoryList<TeamDto>
        kind="teams"
        title="Équipes"
        create="Nouvelle équipe"
        filter={(entry) => `team=${entry.slug}`}
        columns={[['Canal Slack', (entry) => entry.slack_channel_id ?? 'Aucun']]}
      />
      <DirectoryList<PersonDto>
        kind="people"
        title="Personnes"
        create="Nouvelle personne"
        filter={(entry) => `owner=${entry.id}`}
        columns={[
          ['Équipe', (entry) => entry.team.name],
          ['E-mail', (entry) => entry.email ?? ''],
          ['Slack', (entry) => entry.slack_user_id ?? ''],
        ]}
      />
    </>
  );
}

type Column<T> = [header: string, value: (entry: T) => ReactNode];

function DirectoryList<T extends Entry>({
  kind,
  title,
  create,
  filter,
  columns,
}: {
  kind: Kind;
  title: string;
  create: string;
  filter: (entry: T) => string;
  columns: Column<T>[];
}) {
  const { canWrite } = useSession();
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<T | 'new' | null>(null);
  const { data, error, reload } = useResource<Page<T>>(`/${kind}`, { page, page_size: SIZE });
  const action = useAction();
  const toggle = (entry: T) => {
    const off = kind === 'people' ? 'left' : 'archived';
    const status = (entry as { status?: string }).status === 'active' ? off : 'active';
    void action
      .run(() => api.patch(`/${kind}/${entry.id}`, { revision: entry.revision, status }))
      .then(() => reload());
  };
  return (
    <Section
      title={title}
      action={
        canWrite ? (
          <Button variant="outline" onClick={() => setEditing('new')}>
            <Plus aria-hidden="true" />
            {create}
          </Button>
        ) : null
      }
    >
      <ErrorLine>{error ?? action.error}</ErrorLine>
      {data?.items.length === 0 ? <Empty title="Rien ici pour l’instant" /> : null}
      {data && data.items.length > 0 ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Nom</TableHead>
              {columns.map(([header]) => (
                <TableHead key={header}>{header}</TableHead>
              ))}
              <TableHead>Clés</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.items.map((entry) => {
              const status = (entry as { status?: string }).status;
              const off = status !== undefined && status !== 'active';
              return (
                <TableRow key={entry.id}>
                  <TableCell className={off ? 'text-quiet' : 'font-semibold'}>
                    {nameOf(entry)}
                    {off ? (status === 'left' ? ' (parti)' : ' (archivé)') : ''}
                  </TableCell>
                  {columns.map(([header, value]) => (
                    <TableCell key={header} className="max-w-xs truncate">
                      {value(entry)}
                    </TableCell>
                  ))}
                  <TableCell>
                    <Link
                      className="link"
                      to={`/credentials?${filter(entry)}`}
                      aria-label={`Clés de ${nameOf(entry)} : ${entry.credentials}`}
                    >
                      {entry.credentials}
                    </Link>
                  </TableCell>
                  <TableCell className="text-right">
                    {canWrite ? (
                      <span className="inline-flex gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Modifier ${nameOf(entry)}`}
                          onClick={() => setEditing(entry)}
                        >
                          <Pencil aria-hidden="true" />
                          Modifier
                        </Button>
                        {status !== undefined ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={action.busy}
                            aria-label={`${off ? 'Réactiver' : kind === 'people' ? 'Marquer le départ de' : 'Archiver'} ${nameOf(entry)}`}
                            onClick={() => toggle(entry)}
                          >
                            {off ? 'Réactiver' : kind === 'people' ? 'Départ' : 'Archiver'}
                          </Button>
                        ) : null}
                      </span>
                    ) : null}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      ) : null}
      {data ? <Pager page={page} size={SIZE} total={data.total} onPage={setPage} /> : null}
      {editing ? (
        <DirectoryDialog
          kind={kind}
          entry={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void reload();
          }}
        />
      ) : null}
    </Section>
  );
}
