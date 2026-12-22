import { type FormEvent, useRef } from 'react';
import type { AppDto, PersonDto, ProjectDto, TeamDto } from '../../shared/schemas';
import { api } from '../lib/api';
import { toBody, useAll, useForm } from '../lib/hooks';
import { Field, FormEnd, Modal } from './kit';

export type Kind = 'teams' | 'people' | 'projects' | 'apps';
export type Entry = TeamDto | PersonDto | ProjectDto | AppDto;

export const nameOf = (entry: Entry): string =>
  'display_name' in entry ? entry.display_name : 'label' in entry ? entry.label : entry.name;

const TITLES: Record<Kind, [create: string, edit: string]> = {
  teams: ['Nouvelle équipe', 'Modifier l’équipe'],
  people: ['Nouvelle personne', 'Modifier la personne'],
  projects: ['Nouveau projet', 'Modifier le projet'],
  apps: ['Nouvelle application', 'Modifier l’application'],
};
const LABEL: Record<Kind, 'name' | 'display_name' | 'label'> = {
  teams: 'name',
  people: 'display_name',
  projects: 'name',
  apps: 'label',
};

export const slugify = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);

function initial(kind: Kind, entry: Entry | null): Record<string, unknown> {
  const from = (entry ?? {}) as Record<string, unknown>;
  const label = LABEL[kind];
  const values: Record<string, unknown> = { [label]: from[label] ?? '' };
  if (kind !== 'people') values.slug = from.slug ?? '';
  if (kind === 'people' || kind === 'projects') {
    values.team = (from.team as { id: string } | undefined)?.id ?? '';
  }
  if (kind === 'teams') values.slack_channel_id = from.slack_channel_id ?? '';
  if (kind === 'people') {
    values.email = from.email ?? '';
    values.slack_user_id = from.slack_user_id ?? '';
  }
  if (kind === 'projects') values.description = from.description ?? '';
  if (kind === 'apps') {
    values.console_url = from.console_url ?? '';
    values.default_lifetime_days = from.default_lifetime_days ?? '';
  }
  return values;
}

/** Creates or changes an entry of the directory. */
export function DirectoryDialog({
  kind,
  entry = null,
  onClose,
  onSaved,
}: {
  kind: Kind;
  entry?: Entry | null;
  onClose: () => void;
  onSaved: (entry: Entry) => void;
}) {
  const form = useForm(initial(kind, entry));
  const teams = useAll<TeamDto>('/teams');
  const slugTouched = useRef(entry !== null);
  const label = LABEL[kind];

  const submit = (event: FormEvent) => {
    event.preventDefault();
    // The dialog may sit inside another form of the page.
    event.stopPropagation();
    void form.submit(async (extra) => {
      const body: Record<string, unknown> = { ...toBody(form.values), ...extra };
      if (kind !== 'people' && !slugTouched.current)
        body.slug = slugify(String(form.values[label]));
      if (kind === 'apps') {
        body.default_lifetime_days = form.values.default_lifetime_days
          ? Number(form.values.default_lifetime_days)
          : null;
      }
      if (kind === 'projects') body.description = form.values.description;
      onSaved(
        entry
          ? await api.patch<Entry>(`/${kind}/${entry.id}`, { ...body, revision: entry.revision })
          : await api.post<Entry>(`/${kind}`, body),
      );
    });
  };
  return (
    <Modal title={TITLES[kind][entry ? 1 : 0]} onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        <Field form={form} name={label} label="Nom" required />
        {kind === 'people' || kind === 'projects' ? (
          <Field
            form={form}
            name="team"
            label="Équipe"
            required
            options={[
              ['', 'Choisir'],
              ...teams.items
                .filter((team) => team.status === 'active')
                .map((team) => [team.id, team.name] as const),
            ]}
          />
        ) : null}
        {kind === 'teams' ? (
          <Field
            form={form}
            name="slack_channel_id"
            label="Canal Slack"
            hint="Identifiant du canal, par exemple C0123ABCDEF."
          />
        ) : null}
        {kind === 'people' ? (
          <>
            <Field form={form} name="email" label="E-mail" type="email" />
            <Field
              form={form}
              name="slack_user_id"
              label="Identifiant Slack"
              hint="Profil Slack, puis « Copier l’identifiant du membre »."
            />
          </>
        ) : null}
        {kind === 'projects' ? (
          <Field form={form} name="description" label="Description" multiline />
        ) : null}
        {kind === 'apps' ? (
          <>
            <Field
              form={form}
              name="console_url"
              label="Page des clés chez l’émetteur"
              type="url"
              placeholder="https://"
            />
            <Field
              form={form}
              name="default_lifetime_days"
              label="Durée habituelle d’une clé, en jours"
              type="number"
            />
          </>
        ) : null}
        {entry && kind !== 'people' ? (
          <Field
            form={form}
            name="slug"
            label="Nom court"
            required
            hint="Utilisé par l’API et par l’IA."
          />
        ) : null}
        <FormEnd form={form} submit={entry ? 'Enregistrer' : 'Créer'} onCancel={onClose} />
      </form>
    </Modal>
  );
}
