import { RotateCcw } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { CredentialDto } from '../../shared/schemas';
import { api } from '../lib/api';
import { useForm } from '../lib/hooks';
import { useSession } from '../lib/session';
import { Field, FormEnd, Modal } from './kit';

/** Brings back a closed or deleted entry, under another name if the first was taken. */
export function RestoreButton({
  credential,
  onDone,
}: {
  credential: CredentialDto;
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <RotateCcw aria-hidden="true" />
        Restaurer
      </Button>
      {open ? (
        <RestoreDialog
          credential={credential}
          onClose={() => setOpen(false)}
          onDone={() => {
            setOpen(false);
            onDone();
          }}
        />
      ) : null}
    </>
  );
}

function RestoreDialog({
  credential,
  onClose,
  onDone,
}: {
  credential: CredentialDto;
  onClose: () => void;
  onDone: () => void;
}) {
  const { refresh } = useSession();
  const form = useForm({ new_name: credential.name });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const name = form.values.new_name.trim();
    void form
      .submit((extra) =>
        api.post(`/credentials/${credential.id}/restore`, {
          revision: credential.revision,
          ...(name !== credential.name ? { new_name: name, ...extra } : {}),
        }),
      )
      .then((ok) => {
        if (!ok) return;
        refresh();
        onDone();
      });
  };
  return (
    <Modal
      title="Restaurer la fiche"
      lead={
        credential.status === 'closed'
          ? 'Ses clés sont révoquées : la fiche demandera les dates d’une nouvelle clé.'
          : 'Son historique revient et ses alertes repartent.'
      }
      onClose={onClose}
    >
      <form className="space-y-4" onSubmit={submit}>
        <Field form={form} name="new_name" label="Nom" required />
        <FormEnd form={form} submit="Restaurer la fiche" onCancel={onClose} />
      </form>
    </Modal>
  );
}
