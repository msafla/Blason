import { DatabaseBackup } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { BackupDto, Page } from '../../../shared/schemas';
import { Banner, Confirm, Empty, ErrorLine, Section } from '../../components/kit';
import { api } from '../../lib/api';
import { formatMoment, plural } from '../../lib/format';
import { useAction, useResource } from '../../lib/hooks';
import { useSession } from '../../lib/session';

const REASONS = {
  manual: 'Manuelle',
  pre_import: 'Avant un import',
  pre_restore: 'Avant une restauration',
};
type Preview = {
  id: string;
  backup_id: string;
  losses: { credentials: number; versions: number; audit_events: number };
};

export function Backups() {
  const { refresh } = useSession();
  const { data, error, reload } = useResource<Page<BackupDto>>('/backups', { page_size: 100 });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [restored, setRestored] = useState(false);
  const action = useAction();
  const create = () => void action.run(() => api.post('/backups')).then(() => reload());
  const look = (backup: BackupDto) =>
    void action.run(async () =>
      setPreview(await api.post<Preview>(`/backups/${backup.id}/restore-preview`)),
    );
  const restore = () =>
    void action
      .run(() => api.post(`/backups/${preview?.backup_id}/restore`, { preview_id: preview?.id }))
      .then((ok) => {
        if (!ok) return;
        setPreview(null);
        setRestored(true);
        refresh();
        void reload();
      });
  return (
    <Section
      title="Sauvegardes"
      lead="Elles restent dans le dossier de données : copiez-les aussi ailleurs. Comptes, jetons et registre des envois n’en font pas partie."
      action={
        <Button disabled={action.busy} onClick={create}>
          <DatabaseBackup aria-hidden="true" />
          Sauvegarder maintenant
        </Button>
      }
    >
      <ErrorLine>{error ?? (preview ? null : action.error)}</ErrorLine>
      {restored ? (
        <Banner tone="valid">
          Sauvegarde restaurée. Les alertes déjà parties ne repartiront pas.
        </Banner>
      ) : null}
      {data?.items.length === 0 ? <Empty title="Aucune sauvegarde" /> : null}
      {data && data.items.length > 0 ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Créée le</TableHead>
              <TableHead>Origine</TableHead>
              <TableHead>Taille</TableHead>
              <TableHead>
                <span className="sr-only">Action</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.items.map((backup) => (
              <TableRow key={backup.id}>
                <TableCell>{formatMoment(backup.created_at)}</TableCell>
                <TableCell>{REASONS[backup.reason]}</TableCell>
                <TableCell>{Math.ceil(backup.size_bytes / 1024)} Ko</TableCell>
                <TableCell className="text-right">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={action.busy}
                    onClick={() => look(backup)}
                  >
                    Restaurer
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
      {preview ? (
        <Confirm
          danger
          title="Restaurer cette sauvegarde ?"
          lead={`Vous perdrez ${plural(preview.losses.credentials, 'fiche')}, ${plural(preview.losses.versions, 'version')} et ${plural(preview.losses.audit_events, 'ligne')} d’historique. L’état actuel est sauvegardé juste avant.`}
          action="Restaurer la sauvegarde"
          busy={action.busy}
          error={action.error}
          onConfirm={restore}
          onClose={() => setPreview(null)}
        />
      ) : null}
    </Section>
  );
}
