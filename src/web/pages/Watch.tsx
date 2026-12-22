import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import type { ConnectorDto, CredentialDto, Page, SummaryDto } from '../../shared/schemas';
import { KeyActions } from '../components/KeyActions';
import { Empty, ErrorLine, Pager, StatusBadge } from '../components/kit';
import { dueText, ENVIRONMENT_LABELS, formatDay, plural } from '../lib/format';
import { useResource } from '../lib/hooks';
import { useSession } from '../lib/session';

const SIZE = 25;
const HORIZON = 90;
const URGENT = new Set(['needs_version', 'expired', 'critical']);

/** One question: which key needs someone now, and who? */
export function Watch() {
  const { summary } = useSession();
  const [page, setPage] = useState(1);
  const { data, error, reload } = useResource<Page<CredentialDto>>('/credentials', {
    page,
    page_size: SIZE,
    sort: 'due_on',
  });
  if (error) return <ErrorLine>{error}</ErrorLine>;
  if (!summary || !data) return null;
  if (summary.counts.total === 0) return <FirstKey />;
  return (
    <>
      <Band summary={summary} />
      <section aria-label="Clés par urgence" className="panel">
        <ul className="divide-y">
          {data.items.map((key) => (
            <KeyLine key={key.id} credential={key} onDone={() => void reload()} />
          ))}
        </ul>
        <Pager page={page} size={SIZE} total={data.total} onPage={setPage} />
      </section>
    </>
  );
}

function Band({ summary }: { summary: SummaryDto }) {
  const { counts } = summary;
  const now = counts.needs_version + counts.expired + counts.critical;
  const { data } = useResource<Page<CredentialDto>>('/credentials', {
    page_size: 100,
    sort: 'due_on',
  });
  const facts: [number, string, string][] = [
    [counts.expired, counts.expired > 1 ? 'expirées' : 'expirée', '/credentials?status=expired'],
    [counts.critical, 'à 7 jours ou moins', '/credentials?status=critical'],
    [counts.expiring, 'à 30 jours ou moins', '/credentials?status=expiring'],
    [summary.revoke_pending, 'à révoquer', '/credentials?revoke_pending=true'],
    [summary.unowned, 'sans responsable', '/credentials?unowned=true'],
  ];
  return (
    <section aria-labelledby="veille" className="band space-y-5 p-6">
      <h1 id="veille" className="text-3xl">
        {now === 0
          ? 'Aucune clé à traiter aujourd’hui'
          : `${plural(now, 'clé')} à traiter maintenant`}
      </h1>
      <Ruler keys={data?.items ?? []} />
      <ul className="flex flex-wrap gap-2">
        {facts.map(([count, label, to]) => (
          <li key={label}>
            <Link to={to} className="band-card flex items-baseline gap-2 px-4 py-2 hover:underline">
              <span className="text-2xl font-light">{count}</span>
              <span className="text-sm">{label}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The next 90 days, one mark per key that falls due. */
function Ruler({ keys }: { keys: CredentialDto[] }) {
  const at = (days: number) => `${(Math.min(days, HORIZON) / HORIZON) * 100}%`;
  const due = keys.filter(
    (key) => key.days_left !== null && key.days_left >= 0 && key.days_left <= HORIZON,
  );
  return (
    <nav aria-label={`Échéances des ${HORIZON} prochains jours`} className="ruler">
      {[0, 7, 14, 30, 60, 90].map((days) => (
        <span
          key={days}
          className={`ruler-tick ${days === 14 ? 'max-sm:hidden' : ''}`}
          style={{ left: at(days) }}
          aria-hidden="true"
        >
          <span>{days === 0 ? 'auj.' : `${days} j`}</span>
        </span>
      ))}
      {due.map((key) => (
        <Link
          key={key.id}
          to={`/credentials/${key.id}`}
          className="ruler-mark"
          data-close={(key.days_left as number) <= 7}
          style={{ left: at(key.days_left as number) }}
          title={`${key.name} : ${dueText(key).toLowerCase()}`}
          aria-label={`${key.name}, ${dueText(key).toLowerCase()}`}
        />
      ))}
    </nav>
  );
}

function KeyLine({ credential: key, onDone }: { credential: CredentialDto; onDone: () => void }) {
  return (
    <li
      className="grid gap-x-6 gap-y-3 p-4 md:grid-cols-[10rem_minmax(0,1fr)_14rem]"
      data-status={key.status}
    >
      <div>
        <StatusBadge status={key.status} />
      </div>
      <div className="min-w-0">
        <Link
          to={`/credentials/${key.id}`}
          className="font-semibold hover:text-brand hover:underline"
        >
          {key.name}
        </Link>
        <p className="text-sm text-quiet">
          {key.app.label} · {ENVIRONMENT_LABELS[key.environment]} · {key.project.name}
        </p>
      </div>
      <div className="text-sm">
        <p className={URGENT.has(key.status) ? 'text-danger' : ''}>
          {dueText(key)}
          {key.due_on ? <span className="block text-quiet">{formatDay(key.due_on)}</span> : null}
        </p>
        <p>
          {key.owner && !key.unowned
            ? key.owner.display_name
            : `Sans responsable (${key.team.name})`}
        </p>
      </div>
      {URGENT.has(key.status) || key.revoke_pending ? (
        <div className="space-y-2 md:col-span-2 md:col-start-2">
          {key.revoke_pending ? (
            <p className="text-sm text-warning">
              L’ancienne clé fonctionne encore.{' '}
              <Link className="link" to={`/credentials/${key.id}`}>
                Confirmer sa révocation
              </Link>
            </p>
          ) : null}
          {URGENT.has(key.status) ? <KeyActions credential={key} onDone={onDone} /> : null}
        </div>
      ) : null}
    </li>
  );
}

function FirstKey() {
  const { canWrite, isAdmin } = useSession();
  const { data } = useResource<Page<ConnectorDto>>(isAdmin ? '/connectors' : null);
  return (
    <section className="panel">
      <Empty title="Le registre est vide">
        <p>
          Commencez par la clé dont BLASON dépend : le jeton de son bot Slack. Vous serez relancé
          pour lui comme pour les autres.
        </p>
        {canWrite ? (
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            <Button asChild>
              <Link to="/credentials/new?modele=slack">
                <Plus aria-hidden="true" />
                Créer la fiche du bot Slack
              </Link>
            </Button>
            <Button asChild variant="outline">
              <Link to="/import">Importer un tableur</Link>
            </Button>
            {data?.total === 0 ? (
              <Button asChild variant="outline">
                <Link to="/settings/connecteurs">Brancher Slack</Link>
              </Button>
            ) : null}
          </div>
        ) : null}
      </Empty>
    </section>
  );
}
