import { type FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  IMPORT_COLUMNS,
  type ImportColumn,
  type ImportPreviewDto,
  type ImportUploadDto,
} from '../../shared/schemas';
import {
  Badge,
  Banner,
  Check,
  ErrorLine,
  OFF_ICON,
  OK_ICON,
  PageHeader,
  Section,
} from '../components/kit';
import { ApiClientError, api } from '../lib/api';
import { errorText, FIELD_LABELS, plural } from '../lib/format';
import { useAction } from '../lib/hooks';
import { useSession } from '../lib/session';

const REQUIRED = new Set<ImportColumn>([
  'name',
  'project',
  'app',
  'team',
  'environment',
  'permissions',
  'issued_on',
]);

/** Three steps on one page: the file, the columns, the preview. */
export function Import() {
  const { canWrite, refresh } = useSession();
  const [file, setFile] = useState<ImportUploadDto | null>(null);
  const [preview, setPreview] = useState<ImportPreviewDto | null>(null);
  const [cells, setCells] = useState<string[]>([]);
  const [suspected, setSuspected] = useState(false);
  const [notSecret, setNotSecret] = useState(false);
  const action = useAction();

  const upload = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const chosen = new FormData(form).get('file') as File;
    setPreview(null);
    setFile(null);
    setCells([]);
    void action.run(async () => {
      try {
        setFile(await api.upload<ImportUploadDto>('/imports', chosen, notSecret));
        setSuspected(false);
      } catch (cause) {
        if (cause instanceof ApiClientError && cause.code.startsWith('secret_')) {
          setCells(Object.keys(cause.fields));
          if (cause.code === 'secret_suspected') setSuspected(true);
          form.reset();
          throw new ApiClientError(422, cause.code.replace('secret', 'file_secret'), cause.message);
        }
        throw cause;
      }
    });
  };
  const apply = () =>
    void action.run(async () => {
      setPreview(await api.post<ImportPreviewDto>(`/imports/${file?.import_id}/apply`));
      refresh();
    });
  const cancel = () =>
    void action.run(async () => {
      await api.delete(`/imports/${file?.import_id}`);
      setFile(null);
      setPreview(null);
    });

  if (!canWrite) return <Banner tone="neutral">L’import demande le rôle Éditeur.</Banner>;
  return (
    <>
      <PageHeader
        title="Import"
        lead="Un inventaire existant, en CSV ou XLSX. Le fichier ne doit contenir aucune clé : BLASON le refuse en entier s’il en trouve une."
      />
      <ErrorLine>{action.error}</ErrorLine>
      {cells.length > 0 ? (
        <Banner tone="danger">
          En cause :{' '}
          {cells
            .slice(0, 20)
            .map((cell) => cell.replace(/^1!/, ''))
            .join(', ')}
        </Banner>
      ) : null}

      <Section title="Fichier">
        <form className="space-y-4" onSubmit={upload}>
          <input
            type="file"
            name="file"
            required
            accept=".csv,.xlsx"
            aria-label="Fichier CSV ou XLSX"
            className="block w-full text-sm file:mr-3 file:rounded-full file:border file:border-input file:bg-surface file:px-4 file:py-2"
          />
          {suspected ? (
            <Check checked={notSecret} onChange={setNotSecret}>
              Je confirme que ces cellules ne contiennent pas de clé
            </Check>
          ) : null}
          <Button type="submit" disabled={action.busy}>
            Lire le fichier
          </Button>
        </form>
      </Section>

      {file && !preview ? (
        <Mapping key={file.import_id} file={file} onPreview={setPreview} onCancel={cancel} />
      ) : null}
      {preview ? (
        <Section
          title={preview.status === 'applied' ? 'Import terminé' : 'Aperçu'}
          lead={
            preview.status === 'applied'
              ? 'Une sauvegarde a été créée juste avant.'
              : 'Rien n’est encore enregistré.'
          }
        >
          <Preview preview={preview} />
          {preview.status === 'applied' ? (
            <Button asChild>
              <Link to="/credentials">Voir les clés</Link>
            </Button>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button disabled={action.busy || preview.counts.create === 0} onClick={apply}>
                Importer {plural(preview.counts.create, 'clé')}
              </Button>
              <Button variant="outline" onClick={() => setPreview(null)}>
                Revoir les colonnes
              </Button>
              <Button variant="outline" onClick={cancel}>
                Abandonner
              </Button>
            </div>
          )}
        </Section>
      ) : null}
    </>
  );
}

function Mapping({
  file,
  onPreview,
  onCancel,
}: {
  file: ImportUploadDto;
  onPreview: (preview: ImportPreviewDto) => void;
  onCancel: () => void;
}) {
  const [sheetName, setSheetName] = useState(file.sheets[0]?.name ?? '');
  const [columns, setColumns] = useState<Partial<Record<ImportColumn, number>>>(
    file.suggested_mapping,
  );
  const [create, setCreate] = useState(false);
  const action = useAction();
  const sheet = file.sheets.find((item) => item.name === sheetName);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () =>
      onPreview(
        await api.put<ImportPreviewDto>(`/imports/${file.import_id}/mapping`, {
          ...(file.sheets.length > 1 ? { sheet: sheetName } : {}),
          columns,
          create_missing: create,
        }),
      ),
    );
  };
  return (
    <Section
      title="Colonnes"
      lead={`${plural(sheet?.rows ?? 0, 'ligne')} à lire. Vérifiez la correspondance proposée.`}
    >
      <form className="space-y-4" onSubmit={submit}>
        {file.sheets.length > 1 ? (
          <label className="block text-sm">
            <span className="mb-1 block">Feuille</span>
            <select
              className="select"
              value={sheetName}
              onChange={(event) => {
                setSheetName(event.target.value);
                setColumns({});
              }}
            >
              {file.sheets.map((item) => (
                <option key={item.name}>{item.name}</option>
              ))}
            </select>
          </label>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {IMPORT_COLUMNS.map((column) => (
            <label key={column} className="text-sm">
              <span className="mb-1 block">
                {FIELD_LABELS[column]}
                {REQUIRED.has(column) ? '' : <span className="text-quiet"> (facultatif)</span>}
              </span>
              <select
                className="select w-full"
                required={REQUIRED.has(column)}
                value={columns[column] ?? ''}
                onChange={(event) => {
                  const { [column]: _, ...rest } = columns;
                  setColumns(
                    event.target.value === ''
                      ? rest
                      : { ...rest, [column]: Number(event.target.value) },
                  );
                }}
              >
                <option value="">Aucune</option>
                {sheet?.headers.map((header, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the position is the identity of a column
                  <option key={index} value={index}>
                    {header || `Colonne ${index + 1}`}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
        <Check checked={create} onChange={setCreate}>
          Créer les équipes, projets et applications inconnus
        </Check>
        <ErrorLine>{action.error}</ErrorLine>
        <div className="flex gap-2">
          <Button type="submit" disabled={action.busy}>
            Voir l’aperçu
          </Button>
          <Button type="button" variant="outline" onClick={onCancel}>
            Abandonner
          </Button>
        </div>
      </form>
    </Section>
  );
}

const ACTIONS = {
  create: ['valid', OK_ICON, 'À créer'],
  skip: ['neutral', OFF_ICON, 'Déjà connue'],
  invalid: ['danger', OFF_ICON, 'Refusée'],
} as const;

function Preview({ preview }: { preview: ImportPreviewDto }) {
  const { teams, projects, apps } = preview.new_entries;
  const added = [...teams, ...projects, ...apps];
  return (
    <div className="space-y-4">
      <p>
        {plural(preview.counts.create, 'clé')} à créer, {preview.counts.skip} déjà connues,{' '}
        {preview.counts.invalid} refusées.
        {added.length > 0 ? ` Nouvelles entrées : ${added.join(', ')}.` : ''}
      </p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Ligne</TableHead>
            <TableHead>Nom</TableHead>
            <TableHead>Résultat</TableHead>
            <TableHead>Détail</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {preview.rows.map((row) => {
            const [tone, icon, label] = ACTIONS[row.action];
            return (
              <TableRow key={row.row_number}>
                <TableCell>{row.row_number}</TableCell>
                <TableCell>{row.name}</TableCell>
                <TableCell>
                  <Badge tone={tone} icon={icon}>
                    {label}
                  </Badge>
                </TableCell>
                <TableCell className="whitespace-normal">
                  {row.action === 'invalid'
                    ? Object.entries(row.errors)
                        .filter(([field], _, all) => field !== '_' || all.length === 1)
                        .map(([field, codes]) => {
                          const name = FIELD_LABELS[field.split('.').pop() as string];
                          return `${name ? `${name} : ` : ''}${errorText(codes[0] ?? '') ?? 'valeur refusée.'}`;
                        })
                        .join(' ')
                    : null}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
