import { Plus } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  type ConnectorDto,
  type DeliveryDto,
  type Page,
  SEVERITIES,
  type TeamDto,
} from '../../../shared/schemas';
import {
  Badge,
  Banner,
  Check,
  Empty,
  ErrorLine,
  Field,
  FormEnd,
  Modal,
  OFF_ICON,
  OK_ICON,
  Section,
} from '../../components/kit';
import { api } from '../../lib/api';
import { SEVERITY_LABELS } from '../../lib/format';
import { useAction, useAll, useForm, useResource } from '../../lib/hooks';

export function Connectors() {
  const { data, error, reload } = useResource<Page<ConnectorDto>>('/connectors', {
    page_size: 100,
  });
  const [editing, setEditing] = useState<ConnectorDto | 'new' | null>(null);
  const [tested, setTested] = useState<DeliveryDto | null>(null);
  const action = useAction();
  const toggle = (item: ConnectorDto) =>
    void action
      .run(() =>
        api.patch(`/connectors/${item.id}`, { revision: item.revision, enabled: !item.enabled }),
      )
      .then(() => reload());
  const test = (item: ConnectorDto) => {
    setTested(null);
    void action.run(async () =>
      setTested(await api.post<DeliveryDto>(`/connectors/${item.id}/test`)),
    );
  };
  return (
    <Section
      title="Connecteurs Slack"
      lead="BLASON n’écrit qu’à slack.com, et seulement si un connecteur est activé. Le jeton du bot reste sur le serveur : ici, seul le nom de sa variable est enregistré."
      action={
        <Button variant="outline" onClick={() => setEditing('new')}>
          <Plus aria-hidden="true" />
          Nouveau connecteur
        </Button>
      }
    >
      <ErrorLine>{error ?? action.error}</ErrorLine>
      {tested ? (
        tested.state === 'sent' ? (
          <Banner tone="valid">Message d’essai envoyé à {tested.target}.</Banner>
        ) : (
          <Banner tone="danger">
            Slack a refusé le message d’essai : {tested.last_error_code}.
          </Banner>
        )
      ) : null}
      {data?.items.length === 0 ? (
        <Empty title="Aucun connecteur">Sans lui, les alertes restent dans BLASON.</Empty>
      ) : null}
      <ul className="divide-y">
        {data?.items.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center gap-4 py-4">
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{item.name}</p>
              <p className="text-sm text-quiet">
                {item.team ? `Équipe ${item.team.name}` : 'Toutes les équipes'}, à partir de «{' '}
                {SEVERITY_LABELS[item.min_severity]} »
              </p>
              <p className="text-sm">
                <code>{item.secret_env}</code> :{' '}
                {item.secret_present ? (
                  'jeton présent'
                ) : (
                  <span className="text-danger">jeton absent du serveur</span>
                )}
              </p>
            </div>
            <Badge
              tone={item.enabled ? 'valid' : 'neutral'}
              icon={item.enabled ? OK_ICON : OFF_ICON}
            >
              {item.enabled ? 'Activé' : 'Désactivé'}
            </Badge>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={action.busy || !item.enabled}
                onClick={() => test(item)}
              >
                Envoyer un essai
              </Button>
              <Button size="sm" variant="outline" onClick={() => setEditing(item)}>
                Modifier
              </Button>
              <Button
                size="sm"
                variant={item.enabled ? 'outline' : 'default'}
                disabled={action.busy}
                onClick={() => toggle(item)}
              >
                {item.enabled ? 'Désactiver' : 'Activer'}
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {editing ? (
        <ConnectorDialog
          connector={editing === 'new' ? null : editing}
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

function ConnectorDialog({
  connector,
  onClose,
  onSaved,
}: {
  connector: ConnectorDto | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const teams = useAll<TeamDto>('/teams');
  const form = useForm({
    name: connector?.name ?? 'Slack',
    secret_env: connector?.secret_env ?? 'BLASON_SECRET_SLACK',
    team: connector?.team?.id ?? '',
    target: connector?.target ?? '',
    min_severity: connector?.min_severity ?? 'info',
    enabled: connector?.enabled ?? true,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void form
      .submit((extra) => {
        const body = {
          ...form.values,
          team: form.values.team || null,
          target: form.values.target || null,
          ...extra,
        };
        return connector
          ? api.patch(`/connectors/${connector.id}`, { ...body, revision: connector.revision })
          : api.post('/connectors', body);
      })
      .then((ok) => ok && onSaved());
  };
  return (
    <Modal title={connector ? 'Modifier le connecteur' : 'Nouveau connecteur'} onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        <Field form={form} name="name" label="Nom" required />
        <Field
          form={form}
          name="secret_env"
          label="Variable qui contient le jeton du bot"
          required
          hint="Le nom de la variable du serveur, jamais le jeton."
        />
        <Field
          form={form}
          name="team"
          label="Équipe"
          options={[['', 'Toutes'], ...teams.items.map((team) => [team.id, team.name] as const)]}
        />
        <Field
          form={form}
          name="target"
          label="Canal de repli"
          hint="Utilisé si l’équipe n’a pas de canal. Par exemple C0123ABCDEF."
        />
        <Field
          form={form}
          name="min_severity"
          label="À partir de"
          required
          options={SEVERITIES.map((item) => [item, SEVERITY_LABELS[item]] as const)}
        />
        <Check checked={form.values.enabled} onChange={(value) => form.set('enabled', value)}>
          Activé
        </Check>
        <FormEnd form={form} submit={connector ? 'Enregistrer' : 'Créer'} onCancel={onClose} />
      </form>
    </Modal>
  );
}
