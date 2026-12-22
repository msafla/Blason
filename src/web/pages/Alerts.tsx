import { BellRing } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { AlertDto, DeliveryDto, Page } from '../../shared/schemas';
import { Empty, ErrorLine, PageHeader, Pager, SeverityBadge } from '../components/kit';
import { Tabs } from '../components/Tabs';
import { api } from '../lib/api';
import {
  actorText,
  daysText,
  ENVIRONMENT_LABELS,
  formatDay,
  formatMoment,
  plural,
} from '../lib/format';
import { useAction, useResource } from '../lib/hooks';
import { useSession } from '../lib/session';

const SIZE = 50;

export function Alerts() {
  const [params] = useSearchParams();
  const view = params.get('vue') ?? '';
  return (
    <>
      <PageHeader
        title="Alertes"
        lead="Une alerte se ferme seule quand la clé est renouvelée, close ou supprimée."
      />
      <Tabs
        tabs={[
          ['', 'En cours'],
          ['prises', 'Prises en charge'],
          ['envois', 'Envois échoués'],
        ]}
      />
      {view === 'envois' ? (
        <Deliveries />
      ) : (
        <AlertList key={view} state={view === 'prises' ? 'acknowledged' : 'open'} />
      )}
    </>
  );
}

const WHAT: Record<AlertDto['kind'], string> = {
  expiry: 'Expiration',
  review: 'Revue',
  revoke: 'Ancienne clé à révoquer',
};

function sending({ sent, pending, dead }: AlertDto['deliveries']): string {
  if (dead > 0) return plural(dead, 'envoi échoué', 'envois échoués');
  if (pending > 0) return 'Envoi en cours';
  return sent > 0 ? 'Envoyée' : 'Aucun destinataire';
}

function AlertList({ state }: { state: 'open' | 'acknowledged' }) {
  const { canWrite, refresh } = useSession();
  const [page, setPage] = useState(1);
  const { data, error, reload } = useResource<Page<AlertDto>>('/alerts', {
    state,
    page,
    page_size: SIZE,
  });
  const action = useAction();
  if (error) return <ErrorLine>{error}</ErrorLine>;
  if (!data) return null;
  const take = (alert: AlertDto) =>
    void action
      .run(() => api.post(`/alerts/${alert.id}/acknowledge`))
      .then(async () => {
        await reload();
        refresh();
      });
  return (
    <>
      <ErrorLine>{action.error}</ErrorLine>
      <section className="panel" aria-label="Alertes">
        {data.items.length === 0 ? (
          <Empty
            title={state === 'open' ? 'Aucune alerte en cours' : 'Aucune alerte prise en charge'}
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Gravité</TableHead>
                <TableHead>Clé</TableHead>
                <TableHead>Objet</TableHead>
                <TableHead>Slack</TableHead>
                <TableHead>
                  {state === 'open' ? (
                    <span className="sr-only">Action</span>
                  ) : (
                    'Prise en charge par'
                  )}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.items.map((alert) => (
                <TableRow key={alert.id}>
                  <TableCell>
                    <SeverityBadge severity={alert.severity} />
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    <Link
                      className="font-semibold hover:text-brand hover:underline"
                      to={`/credentials/${alert.credential.id}`}
                    >
                      {alert.credential.name}
                    </Link>
                    <span className="block text-quiet">
                      {ENVIRONMENT_LABELS[alert.credential.environment]} ·{' '}
                      {alert.credential.owner ?? 'Sans responsable'}
                    </span>
                  </TableCell>
                  <TableCell>
                    {WHAT[alert.kind]} : {daysText(alert.days_left)}
                    <span className="block text-quiet">{formatDay(alert.due_on)}</span>
                  </TableCell>
                  <TableCell>{sending(alert.deliveries)}</TableCell>
                  <TableCell>
                    {state === 'acknowledged' ? actorText(alert.acknowledged_by) : null}
                    {state === 'open' && canWrite ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={action.busy}
                        onClick={() => take(alert)}
                      >
                        <BellRing aria-hidden="true" />
                        Je m’en charge
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <Pager page={page} size={SIZE} total={data.total} onPage={setPage} />
      </section>
    </>
  );
}

const REASONS: Record<string, string> = {
  channel_not_found: 'Le canal n’existe pas, ou le bot n’y est pas invité.',
  not_in_channel: 'Invitez le bot dans ce canal.',
  is_archived: 'Ce canal est archivé.',
  invalid_auth: 'Slack refuse le jeton du bot.',
  token_revoked: 'Le jeton du bot a été révoqué.',
  account_inactive: 'L’app Slack a été désinstallée.',
  missing_scope: 'Il manque une permission à l’app Slack.',
  secret_missing: 'Le jeton du bot est absent du serveur.',
};

function Deliveries() {
  const { canWrite, refresh } = useSession();
  const [page, setPage] = useState(1);
  const { data, error, reload } = useResource<Page<DeliveryDto>>('/deliveries', {
    state: 'dead',
    page,
    page_size: SIZE,
  });
  const action = useAction();
  if (error) return <ErrorLine>{error}</ErrorLine>;
  if (!data) return null;
  const retry = (delivery: DeliveryDto) =>
    void action
      .run(() => api.post(`/deliveries/${delivery.id}/retry`))
      .then(async () => {
        await reload();
        refresh();
      });
  return (
    <>
      <ErrorLine>{action.error}</ErrorLine>
      <section className="panel" aria-label="Envois échoués">
        {data.items.length === 0 ? (
          <Empty title="Aucun envoi échoué" />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Clé</TableHead>
                <TableHead>Destinataire</TableHead>
                <TableHead>Cause</TableHead>
                <TableHead>Créé le</TableHead>
                <TableHead>
                  <span className="sr-only">Action</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.items.map((delivery) => (
                <TableRow key={delivery.id}>
                  <TableCell>{delivery.credential?.name ?? 'Résumé de la semaine'}</TableCell>
                  <TableCell>
                    {delivery.target}
                    <span className="block text-quiet">{delivery.connector.name}</span>
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    {REASONS[delivery.last_error_code ?? ''] ?? 'Slack n’a pas accepté le message.'}
                    <code className="block text-quiet">{delivery.last_error_code}</code>
                  </TableCell>
                  <TableCell>{formatMoment(delivery.created_at)}</TableCell>
                  <TableCell>
                    {canWrite ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={action.busy}
                        onClick={() => retry(delivery)}
                      >
                        Renvoyer
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <Pager page={page} size={SIZE} total={data.total} onPage={setPage} />
      </section>
    </>
  );
}
