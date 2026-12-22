import { ExternalLink, Pencil, ShieldCheck } from 'lucide-react';
import { type FormEvent, type ReactNode, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { AuditDto, CredentialDto, Page, VersionDto } from '../../shared/schemas';
import {
  IdentityFields,
  identityBody,
  identityOf,
  PermissionFields,
  useDirectory,
} from '../components/CredentialFields';
import { Diff } from '../components/Diff';
import { KeyActions, RevokeDialog } from '../components/KeyActions';
import {
  Badge,
  ErrorLine,
  Field,
  FormEnd,
  Modal,
  PageHeader,
  Pager,
  Section,
  StatusBadge,
} from '../components/kit';
import { RestoreButton } from '../components/RestoreButton';
import { api } from '../lib/api';
import {
  ACTION_LABELS,
  actorText,
  dueText,
  ENVIRONMENT_LABELS,
  formatDay,
  formatMoment,
  KIND_LABELS,
  LEVEL_LABELS,
  SOURCE_LABELS,
  VERSION_STATE_LABELS,
} from '../lib/format';
import { useForm, useResource } from '../lib/hooks';
import { useSession } from '../lib/session';

export function Credential() {
  const { id } = useParams();
  const { canWrite } = useSession();
  const { data: key, error, reload } = useResource<CredentialDto>(`/credentials/${id}`);
  const [dialog, setDialog] = useState<'edit' | 'permissions' | 'vault' | null>(null);
  if (error) return <ErrorLine>{error}</ErrorLine>;
  if (!key) return null;
  const live = key.status !== 'closed' && key.status !== 'deleted';
  const vault = key.current_version?.vault_url;
  const done = () => {
    setDialog(null);
    void reload();
  };
  return (
    <>
      <PageHeader
        title={key.name}
        lead={`${key.app.label} · ${ENVIRONMENT_LABELS[key.environment]} · ${key.project.name}`}
      >
        {vault ? (
          <Button asChild>
            <a href={vault} target="_blank" rel="noopener noreferrer">
              <ExternalLink aria-hidden="true" />
              Ouvrir le coffre
            </a>
          </Button>
        ) : null}
        {canWrite && live ? (
          <Button variant="outline" onClick={() => setDialog('edit')}>
            <Pencil aria-hidden="true" />
            Modifier la fiche
          </Button>
        ) : null}
        {canWrite && !live ? <RestoreButton credential={key} onDone={done} /> : null}
      </PageHeader>

      <section aria-label="État de la clé" className="panel space-y-5 p-6">
        <div className="flex flex-wrap items-center gap-3">
          <StatusBadge status={key.status} />
          <p className="text-xl font-light">{dueText(key)}</p>
        </div>
        <KeyActions credential={key} onDone={() => void reload()} />
        <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
          <Fact label="Émise le">
            {key.current_version ? formatDay(key.current_version.issued_on) : 'Aucune clé'}
          </Fact>
          <Fact label={key.current_version?.review_on ? 'À revoir le' : 'Expire le'}>
            {key.due_on ? formatDay(key.due_on) : 'Aucune date'}
          </Fact>
          <Fact label="Responsable">
            {key.owner
              ? `${key.owner.display_name}${key.owner.status === 'left' ? ' (parti)' : ''}`
              : 'Personne'}
          </Fact>
          <Fact label="Remplaçant">{key.backup_owner?.display_name ?? 'Personne'}</Fact>
          <Fact label="Équipe">
            <Link className="link" to={`/credentials?team=${key.team.slug}`}>
              {key.team.name}
            </Link>
          </Fact>
          <Fact label="Type">{KIND_LABELS[key.kind]}</Fact>
          <Fact label="Derniers caractères">
            {key.current_version?.key_hint ?? 'Non renseignés'}
          </Fact>
          <Fact label="Chez l’émetteur">
            {key.app.console_url ? (
              <a
                className="link"
                href={key.app.console_url}
                target="_blank"
                rel="noopener noreferrer"
              >
                Console {key.app.label}
              </a>
            ) : (
              key.app.label
            )}
          </Fact>
          {key.current_version?.no_expiry_reason ? (
            <Fact label="Pourquoi sans expiration">{key.current_version.no_expiry_reason}</Fact>
          ) : null}
          {key.usage_note ? (
            <Fact label="Où la clé sert" wide>
              {key.usage_note}
            </Fact>
          ) : null}
        </dl>
        {canWrite && key.current_version ? (
          <Button size="sm" variant="outline" onClick={() => setDialog('vault')}>
            Changer le lien du coffre
          </Button>
        ) : null}
      </section>

      <Section
        title="Permissions"
        action={
          canWrite && live ? (
            <Button size="sm" variant="outline" onClick={() => setDialog('permissions')}>
              <Pencil aria-hidden="true" />
              Modifier les permissions
            </Button>
          ) : null
        }
      >
        <ul className="flex flex-wrap gap-2">
          {key.permissions.map((item) => (
            <li key={item.permission}>
              <Badge tone={item.level === 'admin' ? 'warning' : 'neutral'} icon={ShieldCheck}>
                {item.permission} · {LEVEL_LABELS[item.level]}
              </Badge>
            </li>
          ))}
        </ul>
      </Section>
      <Versions key={`v${key.revision}`} credential={key} onDone={() => void reload()} />
      <History key={`h${key.revision}`} id={key.id} />

      {dialog === 'edit' ? (
        <EditDialog credential={key} onDone={done} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === 'permissions' ? (
        <PermissionsDialog credential={key} onDone={done} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === 'vault' ? (
        <VaultDialog credential={key} onDone={done} onClose={() => setDialog(null)} />
      ) : null}
    </>
  );
}

function Fact({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className={wide ? 'sm:col-span-2 lg:col-span-4' : ''}>
      <dt className="text-sm text-quiet">{label}</dt>
      <dd className="whitespace-pre-line break-words">{children}</dd>
    </div>
  );
}

type DialogProps = { credential: CredentialDto; onDone: () => void; onClose: () => void };

function EditDialog({ credential, onDone, onClose }: DialogProps) {
  const directory = useDirectory();
  const form = useForm<Record<string, unknown>>(identityOf(credential));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void form
      .submit((extra) =>
        api.patch(`/credentials/${credential.id}`, {
          ...identityBody(form.values),
          ...extra,
          revision: credential.revision,
        }),
      )
      .then((ok) => ok && onDone());
  };
  return (
    <Modal wide title="Modifier la fiche" onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        <IdentityFields form={form} directory={directory} />
        <FormEnd form={form} submit="Enregistrer" onCancel={onClose} />
      </form>
    </Modal>
  );
}

function PermissionsDialog({ credential, onDone, onClose }: DialogProps) {
  const form = useForm<Record<string, unknown>>({ permissions: credential.permissions });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void form
      .submit((extra) =>
        api.put(`/credentials/${credential.id}/permissions`, {
          permissions: form.values.permissions,
          ...extra,
          revision: credential.revision,
        }),
      )
      .then((ok) => ok && onDone());
  };
  return (
    <Modal
      title="Modifier les permissions"
      lead="Ce que la clé peut faire chez l’émetteur."
      onClose={onClose}
    >
      <form className="space-y-4" onSubmit={submit}>
        <PermissionFields form={form} />
        <FormEnd form={form} submit="Enregistrer" onCancel={onClose} />
      </form>
    </Modal>
  );
}

function VaultDialog({ credential, onDone, onClose }: DialogProps) {
  const version = credential.current_version;
  const form = useForm({ vault_url: version?.vault_url ?? '', key_hint: version?.key_hint ?? '' });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void form
      .submit((extra) =>
        api.patch(`/credentials/${credential.id}/versions/${version?.version_no}`, {
          vault_url: form.values.vault_url || null,
          key_hint: form.values.key_hint || null,
          ...extra,
          revision: credential.revision,
        }),
      )
      .then((ok) => ok && onDone());
  };
  return (
    <Modal title="Retrouver la clé" onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        <Field
          form={form}
          name="vault_url"
          label="Lien du coffre"
          placeholder="https:// ou op://"
        />
        <Field form={form} name="key_hint" label="Derniers caractères" hint="4 au plus." />
        <FormEnd form={form} submit="Enregistrer" onCancel={onClose} />
      </form>
    </Modal>
  );
}

function Versions({ credential, onDone }: { credential: CredentialDto; onDone: () => void }) {
  const { canWrite } = useSession();
  const [revoking, setRevoking] = useState<number | null>(null);
  const { data, error } = useResource<Page<VersionDto>>(`/credentials/${credential.id}/versions`, {
    page_size: 100,
  });
  return (
    <Section title="Versions">
      <ErrorLine>{error}</ErrorLine>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Version</TableHead>
            <TableHead>État</TableHead>
            <TableHead>Émise le</TableHead>
            <TableHead>Échéance</TableHead>
            <TableHead>Révocation</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {data?.items.map((version) => (
            <TableRow key={version.id}>
              <TableCell>{version.version_no}</TableCell>
              <TableCell>{VERSION_STATE_LABELS[version.state]}</TableCell>
              <TableCell>{formatDay(version.issued_on)}</TableCell>
              <TableCell>
                {formatDay((version.expires_on ?? version.review_on) as string)}
              </TableCell>
              <TableCell>
                {version.revoked_on ? `Révoquée le ${formatDay(version.revoked_on)}` : null}
                {version.revoke_by ? `Avant le ${formatDay(version.revoke_by)}` : null}
                {version.state === 'superseded' && canWrite ? (
                  <Button
                    size="sm"
                    className="ml-3"
                    onClick={() => setRevoking(version.version_no)}
                  >
                    Elle est révoquée
                  </Button>
                ) : null}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {revoking !== null ? (
        <RevokeDialog
          credential={credential}
          no={revoking}
          onClose={() => setRevoking(null)}
          onDone={() => {
            setRevoking(null);
            onDone();
          }}
        />
      ) : null}
    </Section>
  );
}

function History({ id }: { id: string }) {
  const [page, setPage] = useState(1);
  const { data, error } = useResource<Page<AuditDto>>(`/credentials/${id}/audit-events`, {
    page,
    page_size: 20,
  });
  return (
    <Section title="Historique">
      <ErrorLine>{error}</ErrorLine>
      <ol className="divide-y">
        {data?.items.map((event) => (
          <li key={event.id} className="py-3">
            <details>
              <summary className="cursor-pointer">
                <span className="font-semibold">{ACTION_LABELS[event.action] ?? event.action}</span>{' '}
                <span className="text-sm text-quiet">
                  {formatMoment(event.at_utc)}, {actorText(event.actor)} (
                  {SOURCE_LABELS[event.source]})
                </span>
              </summary>
              <div className="mt-3 pl-4">
                <Diff before={event.before} after={event.after} />
              </div>
            </details>
          </li>
        ))}
      </ol>
      {data ? <Pager page={page} size={20} total={data.total} onPage={setPage} /> : null}
    </Section>
  );
}
