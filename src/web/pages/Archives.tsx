import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { CredentialDto, Page } from '../../shared/schemas';
import { Empty, ErrorLine, PageHeader, Pager } from '../components/kit';
import { RestoreButton } from '../components/RestoreButton';
import { Tabs } from '../components/Tabs';
import { ENVIRONMENT_LABELS, formatMoment } from '../lib/format';
import { useResource } from '../lib/hooks';
import { useSession } from '../lib/session';

const SIZE = 50;

export function Archives() {
  const [params] = useSearchParams();
  const status = params.get('vue') === 'supprimees' ? 'deleted' : 'closed';
  return (
    <>
      <PageHeader
        title="Archives"
        lead="Les fiches closes ou supprimées gardent leur historique et peuvent revenir."
      />
      <Tabs
        tabs={[
          ['', 'Closes'],
          ['supprimees', 'Supprimées'],
        ]}
      />
      <List key={status} status={status} />
    </>
  );
}

function List({ status }: { status: 'closed' | 'deleted' }) {
  const { canWrite } = useSession();
  const [page, setPage] = useState(1);
  const { data, error, reload } = useResource<Page<CredentialDto>>('/credentials', {
    status,
    page,
    page_size: SIZE,
    sort: '-updated_at',
  });
  if (error) return <ErrorLine>{error}</ErrorLine>;
  if (!data) return null;
  return (
    <section className="panel" aria-label="Fiches archivées">
      {data.items.length === 0 ? (
        <Empty title={status === 'closed' ? 'Aucune fiche close' : 'Aucune fiche supprimée'} />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Clé</TableHead>
              <TableHead>Application</TableHead>
              <TableHead>Projet</TableHead>
              <TableHead>Archivée le</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.items.map((key) => (
              <TableRow key={key.id}>
                <TableCell>
                  <Link
                    className="font-semibold hover:text-brand hover:underline"
                    to={`/credentials/${key.id}`}
                  >
                    {key.name}
                  </Link>
                  <span className="block text-quiet">{ENVIRONMENT_LABELS[key.environment]}</span>
                </TableCell>
                <TableCell>{key.app.label}</TableCell>
                <TableCell>{key.project.name}</TableCell>
                <TableCell>{formatMoment(key.updated_at)}</TableCell>
                <TableCell className="text-right">
                  {canWrite ? (
                    <RestoreButton credential={key} onDone={() => void reload()} />
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <Pager page={page} size={SIZE} total={data.total} onPage={setPage} />
    </section>
  );
}
