import { type FormEvent, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { CredentialDto } from '../../shared/schemas';
import {
  emptyVersion,
  IdentityFields,
  identityBody,
  identityOf,
  PermissionFields,
  useDirectory,
  VersionFields,
  versionBody,
} from '../components/CredentialFields';
import { FormEnd, PageHeader, Section } from '../components/kit';
import { api } from '../lib/api';
import { addDays } from '../lib/format';
import { useForm } from '../lib/hooks';
import { useSession } from '../lib/session';

/** The first entry that BLASON offers to create: its own Slack token. */
const OWN_TOKEN = {
  name: 'Bot Slack de BLASON',
  kind: 'access_token',
  usage_note: 'Envoie les alertes de BLASON. Fourni par BLASON_SECRET_SLACK.',
  permissions: [{ permission: 'chat:write', level: 'write' }],
  never: true,
  'version.no_expiry_reason': 'Les jetons de bot Slack n’expirent pas',
};

export function NewCredential() {
  const { today, refresh } = useSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const own = params.get('modele') === 'slack';
  const directory = useDirectory();
  const form = useForm({
    ...identityOf(null),
    project: params.get('project') ?? '',
    permissions: [{ permission: '', level: 'read' }],
    ...emptyVersion(today),
    ...(own ? { ...OWN_TOKEN, 'version.review_on': addDays(today, 365) } : {}),
  });

  // The date of the instance and the Slack application arrive after the first render.
  const slack = directory.apps.items.find((app) => app.slug === 'slack')?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the default values arrive
  useEffect(() => {
    if (own && slack && !form.values.app) form.set('app', slack);
  }, [slack]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void form.submit(async (extra) => {
      const created = await api.post<CredentialDto>('/credentials', {
        ...identityBody(form.values),
        permissions: form.values.permissions,
        version: versionBody(form.values),
        ...extra,
      });
      refresh();
      navigate(`/credentials/${created.id}`);
    });
  };
  return (
    <form className="mx-auto max-w-4xl space-y-6" onSubmit={submit}>
      <PageHeader
        title="Nouvelle clé"
        lead="Décrivez la clé. BLASON n’enregistre jamais la clé elle-même."
      />
      <Section title="La clé">
        <IdentityFields
          form={form}
          directory={directory}
          onApp={(app) => {
            if (app?.default_lifetime_days && !form.values['version.expires_on']) {
              form.set(
                'version.expires_on',
                addDays(String(form.values['version.issued_on']), app.default_lifetime_days),
              );
            }
          }}
        />
        <PermissionFields form={form} />
      </Section>
      <Section title="Ses dates">
        <VersionFields form={form} />
      </Section>
      <FormEnd form={form} submit="Enregistrer la clé" onCancel={() => navigate(-1)} />
    </form>
  );
}
