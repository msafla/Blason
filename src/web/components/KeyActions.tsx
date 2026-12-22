import { Archive, CalendarCog, RefreshCw, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import type { CredentialDto } from '../../shared/schemas';
import { api } from '../lib/api';
import { useAction, useForm } from '../lib/hooks';
import { useSession } from '../lib/session';
import { VersionFields, versionBody } from './CredentialFields';
import { Banner, ErrorLine, Field, FormEnd, Modal } from './kit';

type Props = { credential: CredentialDto; onDone: () => void };
const revocable = (key: CredentialDto) => key.current_version !== null || key.revoke_pending;

/** The four answers to "this key expires": always available, not only at the end. */
export function KeyActions({ credential, onDone }: Props) {
  const { canWrite, refresh } = useSession();
  const [open, setOpen] = useState<'close' | 'date' | 'delete' | null>(null);
  if (!canWrite || credential.status === 'closed' || credential.status === 'deleted') return null;
  const done = () => {
    setOpen(null);
    refresh();
    onDone();
  };
  const dialog = { credential, onDone: done, onClose: () => setOpen(null) };
  return (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" asChild>
        <Link to={`/credentials/${credential.id}/rotate`}>
          <RefreshCw aria-hidden="true" />
          J’ai renouvelé
        </Link>
      </Button>
      <Button size="sm" variant="outline" onClick={() => setOpen('close')}>
        <Archive aria-hidden="true" />
        Plus utilisée
      </Button>
      {credential.current_version ? (
        <Button size="sm" variant="outline" onClick={() => setOpen('date')}>
          <CalendarCog aria-hidden="true" />
          Corriger la date
        </Button>
      ) : null}
      <Button size="sm" variant="outline" onClick={() => setOpen('delete')}>
        <Trash2 aria-hidden="true" />
        Supprimer
      </Button>
      {open === 'close' ? <CloseDialog {...dialog} /> : null}
      {open === 'date' ? <DateDialog {...dialog} /> : null}
      {open === 'delete' ? <DeleteDialog {...dialog} /> : null}
    </div>
  );
}

type DialogProps = Props & { onClose: () => void };

function CloseDialog({ credential, onDone, onClose }: DialogProps) {
  const { today } = useSession();
  const form = useForm({ revoked_on: today });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void form
      .submit(() =>
        api.post(`/credentials/${credential.id}/close`, {
          revision: credential.revision,
          ...(revocable(credential) ? { revoked_on: form.values.revoked_on } : {}),
        }),
      )
      .then((ok) => ok && onDone());
  };
  return (
    <Modal
      title="Cette clé ne sert plus"
      lead={`${credential.name} rejoindra les archives, avec son historique.`}
      onClose={onClose}
    >
      <form className="space-y-4" onSubmit={submit}>
        {revocable(credential) ? (
          <Field
            form={form}
            name="revoked_on"
            label="Révoquée chez l’émetteur le"
            type="date"
            required
            hint={<Console credential={credential} />}
          />
        ) : null}
        <FormEnd form={form} submit="Clore la fiche" onCancel={onClose} />
      </form>
    </Modal>
  );
}

function Console({ credential }: { credential: CredentialDto }) {
  const { console_url, label } = credential.app;
  if (!console_url) return <>Révoquez d’abord la clé chez {label}.</>;
  return (
    <>
      Révoquez d’abord la clé dans{' '}
      <a className="link" href={console_url} target="_blank" rel="noopener noreferrer">
        la console {label}
      </a>
      .
    </>
  );
}

function DateDialog({ credential, onDone, onClose }: DialogProps) {
  const version = credential.current_version;
  const form = useForm({
    never: version?.expires_on === null,
    'version.issued_on': version?.issued_on ?? '',
    'version.expires_on': version?.expires_on ?? '',
    'version.review_on': version?.review_on ?? '',
    'version.no_expiry_reason': version?.no_expiry_reason ?? '',
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void form
      .submit((extra) =>
        api.patch(`/credentials/${credential.id}/versions/${version?.version_no}`, {
          ...versionBody(form.values, true),
          ...extra,
          revision: credential.revision,
        }),
      )
      .then((ok) => ok && onDone());
  };
  return (
    <Modal
      title="Corriger la date"
      lead="Pour une date mal saisie. Si la clé a été renouvelée, choisissez plutôt « J’ai renouvelé »."
      onClose={onClose}
    >
      <form className="space-y-4" onSubmit={submit}>
        <VersionFields form={form} dates />
        <FormEnd form={form} submit="Corriger" onCancel={onClose} />
      </form>
    </Modal>
  );
}

function DeleteDialog({ credential, onDone, onClose }: DialogProps) {
  const { busy, error, run } = useAction();
  const remove = () =>
    void run(() =>
      api.delete(`/credentials/${credential.id}`, { revision: credential.revision }),
    ).then((ok) => ok && onDone());
  return (
    <Modal
      title="Supprimer cette fiche ?"
      lead={`${credential.name} : pour une fiche en double ou créée par erreur. Elle reste restaurable depuis Archives.`}
      onClose={onClose}
    >
      {revocable(credential) ? (
        <Banner tone="warning">
          La clé n’est pas révoquée : elle fonctionne peut-être encore chez {credential.app.label},
          et plus personne ne sera relancé. Si elle ne sert plus, choisissez « Plus utilisée ».
        </Banner>
      ) : null}
      <ErrorLine>{error}</ErrorLine>
      <div className="flex gap-2">
        <Button variant="destructive" disabled={busy} onClick={remove}>
          Supprimer la fiche
        </Button>
        <Button variant="outline" onClick={onClose}>
          Annuler
        </Button>
      </div>
    </Modal>
  );
}

/** Confirms that a replaced key was cut at its issuer. */
export function RevokeDialog({ credential, no, onDone, onClose }: DialogProps & { no: number }) {
  const { today, refresh } = useSession();
  const form = useForm({ revoked_on: today });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void form
      .submit(() =>
        api.post(`/credentials/${credential.id}/versions/${no}/revoke`, {
          revision: credential.revision,
          revoked_on: form.values.revoked_on,
        }),
      )
      .then((ok) => {
        if (!ok) return;
        refresh();
        onDone();
      });
  };
  return (
    <Modal title={`Version ${no} révoquée`} onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        <Field
          form={form}
          name="revoked_on"
          label="Révoquée chez l’émetteur le"
          type="date"
          required
          hint={<Console credential={credential} />}
        />
        <FormEnd form={form} submit="Confirmer la révocation" onCancel={onClose} />
      </form>
    </Modal>
  );
}
