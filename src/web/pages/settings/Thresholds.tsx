import { Plus, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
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
import {
  type AlertSettingsDto,
  type Page,
  type PolicyDto,
  RECIPIENTS,
  type Recipient,
  SEVERITIES,
  type Severity,
  type Threshold,
} from '../../../shared/schemas';
import {
  Banner,
  ErrorLine,
  Field,
  FormEnd,
  Modal,
  Section,
  SeverityBadge,
} from '../../components/kit';
import { api } from '../../lib/api';
import { formatDay, plural, RECIPIENT_LABELS, SEVERITY_LABELS } from '../../lib/format';
import { useForm, useResource } from '../../lib/hooks';
import { useSession } from '../../lib/session';

const WEEKDAYS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];

export function Thresholds() {
  const { canWrite } = useSession();
  const settings = useResource<AlertSettingsDto>('/settings/alerts');
  const policies = useResource<Page<PolicyDto>>('/alert-policies', { page_size: 100 });
  const [editing, setEditing] = useState<PolicyDto | 'new' | null>(null);
  return (
    <>
      <ErrorLine>{settings.error ?? policies.error}</ErrorLine>
      {settings.data ? (
        <Schedule
          key={settings.data.revision}
          settings={settings.data}
          onSaved={() => void settings.reload()}
        />
      ) : null}
      {policies.data?.items.map((policy) => (
        <Section
          key={policy.id}
          title={policy.is_default ? `${policy.name} (toutes les clés)` : policy.name}
          lead={`Suivie par ${plural(policy.credentials, 'clé')}. Après l’expiration, relance tous les ${policy.repeat_expired_days} jours.`}
          action={
            canWrite ? (
              <Button size="sm" variant="outline" onClick={() => setEditing(policy)}>
                Modifier les seuils
              </Button>
            ) : null
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Avant l’échéance</TableHead>
                <TableHead>Gravité</TableHead>
                <TableHead>Destinataires</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {policy.thresholds.map((item) => (
                <TableRow key={item.days}>
                  <TableCell>
                    {item.days === 0 ? 'Le jour même' : plural(item.days, 'jour')}
                  </TableCell>
                  <TableCell>
                    <SeverityBadge severity={item.severity} />
                  </TableCell>
                  <TableCell>
                    {item.notify.map((name) => RECIPIENT_LABELS[name]).join(', ')}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Section>
      ))}
      {canWrite ? (
        <Button variant="outline" onClick={() => setEditing('new')}>
          <Plus aria-hidden="true" />
          Nouvelle politique
        </Button>
      ) : null}
      {editing ? (
        <PolicyDialog
          policy={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void policies.reload();
          }}
        />
      ) : null}
    </>
  );
}

function Schedule({ settings, onSaved }: { settings: AlertSettingsDto; onSaved: () => void }) {
  const { canWrite } = useSession();
  const form = useForm({
    alert_time: settings.alert_time,
    timezone: settings.timezone,
    digest_weekday: String(settings.digest_weekday ?? ''),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void form
      .submit(() =>
        api.patch('/settings/alerts', {
          revision: settings.revision,
          alert_time: form.values.alert_time,
          timezone: form.values.timezone,
          digest_weekday: form.values.digest_weekday ? Number(form.values.digest_weekday) : null,
        }),
      )
      .then((ok) => ok && onSaved());
  };
  return (
    <Section
      title="Passage du jour"
      lead={
        settings.last_tick_on
          ? `Dernier passage : ${formatDay(settings.last_tick_on)}. Un jour manqué est rattrapé au redémarrage.`
          : 'Aucun passage pour l’instant.'
      }
    >
      <form className="space-y-4" onSubmit={submit}>
        <fieldset disabled={!canWrite} className="grid gap-4 sm:grid-cols-3">
          <Field form={form} name="alert_time" label="Heure" type="time" required />
          <Field form={form} name="timezone" label="Fuseau horaire" required />
          <Field
            form={form}
            name="digest_weekday"
            label="Résumé de la semaine"
            options={[
              ['', 'Jamais'],
              ...WEEKDAYS.map((day, index) => [String(index + 1), day] as const),
            ]}
          />
        </fieldset>
        {canWrite ? <FormEnd form={form} submit="Enregistrer l’heure" /> : null}
      </form>
    </Section>
  );
}

const STARTING: Threshold[] = [
  { days: 14, severity: 'warning', notify: ['channel', 'owner'] },
  { days: 0, severity: 'critical', notify: ['channel', 'owner', 'backup'] },
];

function PolicyDialog({
  policy,
  onClose,
  onSaved,
}: {
  policy: PolicyDto | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [preview, setPreview] = useState<{ alerts: number } | null>(null);
  const form = useForm({
    name: policy?.name ?? '',
    repeat_expired_days: String(policy?.repeat_expired_days ?? 7),
    thresholds: policy?.thresholds ?? STARTING,
  });
  const rows = form.values.thresholds;
  const update = (index: number, change: Partial<Threshold>) => {
    setPreview(null);
    form.set(
      'thresholds',
      rows.map((row, at) => (at === index ? { ...row, ...change } : row)),
    );
  };
  const rules = () => ({
    thresholds: rows,
    repeat_expired_days: Number(form.values.repeat_expired_days),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void form
      .submit((extra) => {
        const body = { name: form.values.name, ...rules(), ...extra };
        return policy
          ? api.patch(`/alert-policies/${policy.id}`, { ...body, revision: policy.revision })
          : api.post('/alert-policies', body);
      })
      .then((ok) => ok && onSaved());
  };
  const simulate = () =>
    void form.submit(async () =>
      setPreview(
        await api.post<{ alerts: number }>(`/alert-policies/${policy?.id}/preview`, rules()),
      ),
    );
  return (
    <Modal
      wide
      title={policy ? 'Modifier les seuils' : 'Nouvelle politique'}
      lead="De 1 à 10 seuils. Le changement s’applique au passage suivant."
      onClose={onClose}
    >
      <form className="space-y-4" onSubmit={submit}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field form={form} name="name" label="Nom" required />
          <Field
            form={form}
            name="repeat_expired_days"
            label="Relance après l’expiration, en jours"
            type="number"
            required
          />
        </div>
        <fieldset className="space-y-3">
          <legend className="mb-1 text-sm">Seuils</legend>
          {rows.map((row, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity of their own
            <div key={index} className="flex flex-wrap items-center gap-3">
              <Input
                type="number"
                min={0}
                max={365}
                required
                className="w-24"
                aria-label={`Jours avant l’échéance, seuil ${index + 1}`}
                value={row.days}
                onChange={(event) => update(index, { days: Number(event.target.value) })}
              />
              <span className="text-sm">jours avant</span>
              <select
                className="select"
                aria-label={`Gravité, seuil ${index + 1}`}
                value={row.severity}
                onChange={(event) => update(index, { severity: event.target.value as Severity })}
              >
                {SEVERITIES.map((item) => (
                  <option key={item} value={item}>
                    {SEVERITY_LABELS[item]}
                  </option>
                ))}
              </select>
              {RECIPIENTS.map((name: Recipient) => (
                <label key={name} className="flex items-center gap-1.5 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-brand"
                    checked={row.notify.includes(name)}
                    onChange={(event) =>
                      update(index, {
                        notify: RECIPIENTS.filter((item) =>
                          item === name ? event.target.checked : row.notify.includes(item),
                        ),
                      })
                    }
                  />
                  {RECIPIENT_LABELS[name]}
                </label>
              ))}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Retirer le seuil ${index + 1}`}
                disabled={rows.length === 1}
                onClick={() =>
                  form.set(
                    'thresholds',
                    rows.filter((_, at) => at !== index),
                  )
                }
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </div>
          ))}
          {form.errors.thresholds ? (
            <p className="text-sm text-danger">{form.errors.thresholds}</p>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={rows.length >= 10}
            onClick={() =>
              form.set('thresholds', [...rows, { days: 60, severity: 'info', notify: ['channel'] }])
            }
          >
            <Plus aria-hidden="true" />
            Ajouter un seuil
          </Button>
        </fieldset>
        {preview ? (
          <Banner tone="neutral">
            {preview.alerts === 0
              ? 'Aucune alerte ne partirait.'
              : `${plural(preview.alerts, 'alerte partirait', 'alertes partiraient')} au prochain passage.`}
          </Banner>
        ) : null}
        {policy ? (
          <Button type="button" variant="outline" size="sm" onClick={simulate}>
            Simuler
          </Button>
        ) : null}
        <FormEnd form={form} submit="Enregistrer les seuils" onCancel={onClose} />
      </form>
    </Modal>
  );
}
