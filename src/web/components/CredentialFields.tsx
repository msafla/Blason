import { Plus, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type {
  AppDto,
  CredentialDto,
  PersonDto,
  PolicyDto,
  ProjectDto,
  TeamDto,
} from '../../shared/schemas';
import { ENVIRONMENTS, KINDS, LEVELS } from '../../shared/schemas';
import { addDays, ENVIRONMENT_LABELS, KIND_LABELS, LEVEL_LABELS } from '../lib/format';
import { type Form, useAll } from '../lib/hooks';
import { useSession } from '../lib/session';
import { DirectoryDialog, type Entry, type Kind } from './DirectoryForm';
import { Check, Field } from './kit';

// biome-ignore lint/suspicious/noExplicitAny: forms of several shapes share these fields
type AnyForm = Form<any>;
type PermissionRow = { permission: string; level: string };

/** Directory entries used by the forms of a key. */
export function useDirectory() {
  return {
    apps: useAll<AppDto>('/apps'),
    projects: useAll<ProjectDto>('/projects'),
    teams: useAll<TeamDto>('/teams'),
    people: useAll<PersonDto>('/people'),
    policies: useAll<PolicyDto>('/alert-policies'),
  };
}
type Directory = ReturnType<typeof useDirectory>;

const active = (entry: { status?: string }) =>
  entry.status === undefined || entry.status === 'active';

function RefField({
  form,
  name,
  label,
  kind,
  options,
  reload,
  required,
  onPick,
}: {
  form: AnyForm;
  name: string;
  label: string;
  kind: Kind;
  options: (readonly [string, string])[];
  reload: () => Promise<void>;
  required?: boolean;
  onPick?: (id: string, created?: Entry) => void;
}) {
  const [creating, setCreating] = useState(false);
  return (
    <div className="flex items-start gap-2">
      <Field
        form={{
          ...form,
          set: (field, value) => {
            form.set(field, value);
            onPick?.(String(value));
          },
        }}
        name={name}
        label={label}
        required={required}
        className="min-w-0 flex-1"
        options={[['', required ? 'Choisir' : 'Personne'], ...options]}
      />
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="mt-6"
        aria-label={`Créer : ${label.toLowerCase()}`}
        title="Créer"
        onClick={() => setCreating(true)}
      >
        <Plus aria-hidden="true" />
      </Button>
      {creating ? (
        <DirectoryDialog
          kind={kind}
          onClose={() => setCreating(false)}
          onSaved={(entry) => {
            setCreating(false);
            void reload().then(() => {
              form.set(name, entry.id);
              onPick?.(entry.id, entry);
            });
          }}
        />
      ) : null}
    </div>
  );
}

/** What the key is, whose it is and what it serves. */
export function IdentityFields({
  form,
  directory,
  onApp,
}: {
  form: AnyForm;
  directory: Directory;
  onApp?: (app: AppDto | undefined) => void;
}) {
  const { apps, projects, teams, people, policies } = directory;
  const persons = people.items.filter(active).map((item) => [item.id, item.display_name] as const);
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Field
        form={form}
        name="name"
        label="Nom"
        required
        placeholder="Déploiement CI"
        className="md:col-span-2"
        hint="Le nom de la clé, jamais la clé."
      />
      <RefField
        form={form}
        name="app"
        label="Application émettrice"
        kind="apps"
        required
        reload={apps.reload}
        options={apps.items.map((item) => [item.id, item.label] as const)}
        onPick={(id, created) =>
          onApp?.((created as AppDto | undefined) ?? apps.items.find((item) => item.id === id))
        }
      />
      <RefField
        form={form}
        name="project"
        label="Projet"
        kind="projects"
        required
        reload={projects.reload}
        options={projects.items.filter(active).map((item) => [item.id, item.name] as const)}
      />
      <RefField
        form={form}
        name="team"
        label="Équipe"
        kind="teams"
        required
        reload={teams.reload}
        options={teams.items.filter(active).map((item) => [item.id, item.name] as const)}
      />
      <Field
        form={form}
        name="environment"
        label="Environnement"
        required
        options={ENVIRONMENTS.map((item) => [item, ENVIRONMENT_LABELS[item] as string] as const)}
      />
      <RefField
        form={form}
        name="owner"
        label="Responsable"
        kind="people"
        reload={people.reload}
        options={persons}
      />
      <RefField
        form={form}
        name="backup_owner"
        label="Remplaçant"
        kind="people"
        reload={people.reload}
        options={persons}
      />
      <Field
        form={form}
        name="kind"
        label="Type"
        required
        options={KINDS.map((item) => [item, KIND_LABELS[item] as string] as const)}
      />
      {policies.items.length > 1 ? (
        <Field
          form={form}
          name="alert_policy"
          label="Politique d’alerte"
          options={[
            ['', 'Par défaut'],
            ...policies.items.map((item) => [item.id, item.name] as const),
          ]}
        />
      ) : null}
      <Field
        form={form}
        name="usage_note"
        label="Où la clé sert"
        multiline
        className="md:col-span-2"
        placeholder="Workflow de déploiement, serveur 2"
      />
    </div>
  );
}

export function PermissionFields({ form }: { form: AnyForm }) {
  const id = useId();
  const rows = form.values.permissions as PermissionRow[];
  const update = (index: number, change: Partial<PermissionRow>) =>
    form.set(
      'permissions',
      rows.map((row, at) => (at === index ? { ...row, ...change } : row)),
    );
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-sm">Permissions accordées à la clé</legend>
      {rows.map((row, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity of their own
        <div key={index} className="flex gap-2">
          <Input
            aria-label={`Permission ${index + 1}`}
            aria-describedby={form.errors.permissions ? id : undefined}
            required
            placeholder="contents"
            value={row.permission}
            onChange={(event) => update(index, { permission: event.target.value })}
          />
          <select
            className="select"
            aria-label={`Niveau ${index + 1}`}
            value={row.level}
            onChange={(event) => update(index, { level: event.target.value })}
          >
            {LEVELS.map((level) => (
              <option key={level} value={level}>
                {LEVEL_LABELS[level]}
              </option>
            ))}
          </select>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`Retirer la permission ${index + 1}`}
            disabled={rows.length === 1}
            onClick={() =>
              form.set(
                'permissions',
                rows.filter((_, at) => at !== index),
              )
            }
          >
            <Trash2 aria-hidden="true" />
          </Button>
        </div>
      ))}
      {form.errors.permissions ? (
        <p id={id} className="text-sm text-danger">
          {form.errors.permissions}
        </p>
      ) : null}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => form.set('permissions', [...rows, { permission: '', level: 'read' }])}
      >
        <Plus aria-hidden="true" />
        Ajouter une permission
      </Button>
    </fieldset>
  );
}

const PRESETS = [30, 90, 365];

export const emptyVersion = (today: string) => ({
  never: false,
  'version.issued_on': today,
  'version.expires_on': '',
  'version.review_on': '',
  'version.no_expiry_reason': '',
  'version.vault_url': '',
  'version.key_hint': '',
});

/** Dates of one real key: an expiry, or a review date with its reason. */
export function VersionFields({ form, dates = false }: { form: AnyForm; dates?: boolean }) {
  const { today } = useSession();
  const issued = String(form.values['version.issued_on'] || today);
  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-2">
        <Field form={form} name="version.issued_on" label="Émise le" type="date" required />
        {form.values.never ? (
          <Field form={form} name="version.review_on" label="À revoir le" type="date" required />
        ) : (
          <div>
            <Field form={form} name="version.expires_on" label="Expire le" type="date" required />
            <div className="mt-2 flex flex-wrap gap-2">
              {PRESETS.map((days) => (
                <Button
                  key={days}
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => form.set('version.expires_on', addDays(issued, days))}
                >
                  {days} jours
                </Button>
              ))}
            </div>
          </div>
        )}
      </div>
      <Check checked={form.values.never === true} onChange={(value) => form.set('never', value)}>
        Cette clé n’expire jamais
      </Check>
      {form.values.never ? (
        <Field
          form={form}
          name="version.no_expiry_reason"
          label="Motif"
          required
          placeholder="L’émetteur ne propose pas d’expiration"
        />
      ) : null}
      {dates ? null : (
        <div className="grid gap-4 md:grid-cols-2">
          <Field
            form={form}
            name="version.vault_url"
            label="Lien du coffre"
            placeholder="https:// ou op://"
            hint="L’adresse de la clé dans votre coffre, pas la clé."
          />
          <Field
            form={form}
            name="version.key_hint"
            label="Derniers caractères"
            hint="4 au plus, pour la reconnaître."
          />
        </div>
      )}
    </div>
  );
}

type Values = Record<string, unknown>;
const orNull = (value: unknown) => (value === '' || value === undefined ? null : value);

/** Body of a version; the unused kind of due date is always cleared. */
export function versionBody(values: Values, dates = false): Values {
  const never = values.never === true;
  return {
    issued_on: values['version.issued_on'],
    expires_on: never ? null : orNull(values['version.expires_on']),
    review_on: never ? orNull(values['version.review_on']) : null,
    no_expiry_reason: never ? orNull(values['version.no_expiry_reason']) : null,
    ...(dates
      ? {}
      : {
          vault_url: orNull(values['version.vault_url']),
          key_hint: orNull(values['version.key_hint']),
        }),
  };
}

export const identityOf = (key: CredentialDto | null) => ({
  name: key?.name ?? '',
  app: key?.app.id ?? '',
  project: key?.project.id ?? '',
  team: key?.team.id ?? '',
  owner: key?.owner?.id ?? '',
  backup_owner: key?.backup_owner?.id ?? '',
  kind: key?.kind ?? 'api_key',
  environment: key?.environment ?? 'production',
  alert_policy: key?.alert_policy_id ?? '',
  usage_note: key?.usage_note ?? '',
});

export const identityBody = (values: Values): Values => ({
  name: values.name,
  app: values.app,
  project: values.project,
  team: values.team,
  owner: orNull(values.owner),
  backup_owner: orNull(values.backup_owner),
  kind: values.kind,
  environment: values.environment,
  alert_policy: orNull(values.alert_policy),
  usage_note: values.usage_note,
});
