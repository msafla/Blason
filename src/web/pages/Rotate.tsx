import { type FormEvent, useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { CredentialDto } from '../../shared/schemas';
import { emptyVersion, VersionFields, versionBody } from '../components/CredentialFields';
import { Banner, ErrorLine, Field, FormEnd, PageHeader, Section } from '../components/kit';
import { api } from '../lib/api';
import { addDays, dueText, formatDay } from '../lib/format';
import { useForm, useResource } from '../lib/hooks';
import { useSession } from '../lib/session';

export function Rotate() {
  const { id } = useParams();
  const { data: key, error } = useResource<CredentialDto>(`/credentials/${id}`);
  const { summary } = useSession();
  if (error) return <ErrorLine>{error}</ErrorLine>;
  // The form starts from the date of the instance: wait for it.
  return key && summary ? <RotateForm credential={key} /> : null;
}

function RotateForm({ credential }: { credential: CredentialDto }) {
  const { today, refresh } = useSession();
  const navigate = useNavigate();
  const previous = credential.current_version;
  const form = useForm({
    ...emptyVersion(today),
    'version.vault_url': previous?.vault_url ?? '',
    'previous.action': 'supersede',
    'previous.revoke_by': addDays(today, 2),
    'previous.revoked_on': today,
  });
  const both = form.values['previous.action'] === 'supersede';
  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void form.submit(async (extra) => {
      await api.post(`/credentials/${credential.id}/rotate`, {
        revision: credential.revision,
        version: versionBody(form.values),
        ...(previous
          ? {
              previous: both
                ? { action: 'supersede', revoke_by: form.values['previous.revoke_by'] }
                : { action: 'revoked', revoked_on: form.values['previous.revoked_on'] },
            }
          : {}),
        ...extra,
      });
      refresh();
      navigate(`/credentials/${credential.id}`);
    });
  };
  const choice = (value: string, title: string, detail: string) => (
    <label className="flex cursor-pointer gap-3 rounded-lg border p-4 has-checked:border-brand has-checked:bg-hover">
      <input
        type="radio"
        name="previous"
        className="mt-1 size-4 accent-brand"
        checked={form.values['previous.action'] === value}
        onChange={() => form.set('previous.action', value)}
      />
      <span>
        <span className="block font-semibold">{title}</span>
        <span className="text-sm text-quiet">{detail}</span>
      </span>
    </label>
  );
  return (
    <form className="mx-auto max-w-4xl space-y-6" onSubmit={submit}>
      <PageHeader title={`Renouveler ${credential.name}`} lead={dueText(credential)} />
      <Section title="La nouvelle clé">
        <VersionFields form={form} />
      </Section>
      {previous ? (
        <Section
          title="L’ancienne clé"
          lead={`Version ${previous.version_no}, émise le ${formatDay(previous.issued_on)}.`}
        >
          <div className="grid gap-3 md:grid-cols-2">
            {choice(
              'supersede',
              'Elle fonctionne encore',
              'BLASON vous relancera jusqu’à sa révocation.',
            )}
            {choice('revoked', 'Elle est déjà révoquée', 'Elle rejoint l’historique.')}
          </div>
          {both ? (
            <Field
              form={form}
              name="previous.revoke_by"
              label="À révoquer avant le"
              type="date"
              required
              className="max-w-xs"
            />
          ) : (
            <Field
              form={form}
              name="previous.revoked_on"
              label="Révoquée le"
              type="date"
              required
              className="max-w-xs"
            />
          )}
        </Section>
      ) : (
        <Banner tone="neutral">
          Aucune clé n’est en service : celle-ci devient la clé de la fiche.
        </Banner>
      )}
      <FormEnd form={form} submit="Enregistrer le renouvellement" onCancel={() => navigate(-1)} />
    </form>
  );
}
