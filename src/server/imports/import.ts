import { randomUUID } from 'node:crypto';
import { IMPORT_MAX_ROWS, IMPORT_TTL_MS, UPLOAD_LIMIT_BYTES } from '../../shared/limits';
import {
  CredentialCreateSchema,
  IMPORT_COLUMNS,
  type ImportColumn,
  type ImportMapping,
  type ImportPreviewDto,
  type ImportUploadDto,
} from '../../shared/schemas';
import { scanForSecrets } from '../../shared/secret-guard';
import { createBackup } from '../backups/backup';
import { runWithPrivateContext } from '../context';
import { fold, withRegistryMutation } from '../db/database';
import { createCredential } from '../domain/credentials';
import { createEntry } from '../domain/directory';
import { AppError, parseGuarded } from '../http/errors';
import type { Runtime } from '../runtime';
import { detectSeparator, parseCsv } from './parse-csv';
import { parseXlsx } from './parse-xlsx';
import { preflightZip } from './zip-preflight';

type Sheet = { name: string; rows: string[][] };
type Row = {
  id: string;
  filename: string;
  sheets_json: string;
  acknowledged: number;
  mapping_json: string | null;
  preview_json: string | null;
  status: ImportPreviewDto['status'];
  expires_at: string;
};

const norm = (value: string): string =>
  fold(value)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const ALIASES: Record<ImportColumn, string[]> = {
  name: ['nom', 'cle', 'nom de la cle', 'key', 'key name'],
  project: ['projet'],
  app: ['application', 'emetteur', 'fournisseur', 'service', 'provider'],
  team: ['equipe'],
  owner: ['responsable', 'proprietaire'],
  backup_owner: ['remplacant', 'suppleant', 'backup'],
  kind: ['type', 'nature'],
  environment: ['environnement', 'env'],
  usage_note: ['usage', 'utilisation', 'note', 'notes', 'description'],
  permissions: ['permission', 'droits', 'scopes'],
  issued_on: ['emission', 'date d emission', 'emise le', 'creation', 'created'],
  expires_on: [
    'expiration',
    'peremption',
    'date de peremption',
    'date d expiration',
    'expire le',
    'expires',
  ],
  review_on: ['revue', 'date de revue', 'a revoir le'],
  no_expiry_reason: ['motif', 'motif sans expiration'],
  vault_url: ['coffre', 'lien coffre', 'lien vers le coffre', 'vault'],
  key_hint: ['derniers caracteres', 'indice', 'hint'],
};

function columnOf(header: string): ImportColumn | null {
  const value = norm(header);
  return (
    IMPORT_COLUMNS.find((column) => norm(column) === value || ALIASES[column].includes(value)) ??
    null
  );
}

const letter = (index: number): string =>
  (index >= 26 ? String.fromCharCode(64 + Math.floor(index / 26)) : '') +
  String.fromCharCode(65 + (index % 26));

/** Looks at every cell of every sheet before anything is stored; names cells, not values. */
function refuseSecretCells(filename: string, sheets: Sheet[], acknowledged: boolean): void {
  const known: Record<string, string[]> = {};
  const suspected: Record<string, string[]> = {};
  const check = (value: string, where: string, link: boolean) => {
    // Only a real link may carry a long identifier; a bare key in that column may not.
    const asLink = link && URL.canParse(value.trim());
    for (const finding of scanForSecrets(value, asLink ? 'vault_url' : '_')) {
      const code = finding.level === 'known' ? 'secret_detected' : 'secret_suspected';
      (finding.level === 'known' ? known : suspected)[where] = [`${code}:${finding.kind}`];
    }
  };
  check(filename, 'filename', false);
  sheets.forEach((sheet, position) => {
    check(sheet.name, `sheet ${position + 1}`, false);
    const links = new Set(
      (sheet.rows[0] ?? []).flatMap((header, index) =>
        columnOf(header) === 'vault_url' ? [index] : [],
      ),
    );
    sheet.rows.forEach((row, line) => {
      row.forEach((value, index) => {
        check(value, `${position + 1}!${letter(index)}${line + 1}`, line > 0 && links.has(index));
      });
    });
  });
  const isKnown = Object.keys(known).length > 0;
  const found = isKnown ? known : suspected;
  if (Object.keys(found).length === 0 || (!isKnown && acknowledged)) return;
  throw new AppError(
    422,
    isKnown ? 'secret_detected' : 'secret_suspected',
    isKnown
      ? 'The file contains an API key. Nothing was stored: remove it from the file, and revoke it if it was shared'
      : 'Cells look like API keys. Nothing was stored: remove them, or confirm that they are not keys',
    Object.fromEntries(Object.entries(found).slice(0, 50)),
  );
}

const PARSE_ERRORS = /^(csv|xlsx|zip|invalid_zip)[a-z_]*$/;

async function readSheets(filename: string, buffer: Buffer): Promise<Sheet[]> {
  try {
    if (/\.csv$/i.test(filename)) {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
      return [{ name: 'CSV', rows: parseCsv(text, detectSeparator(text) ?? ';') }];
    }
    if (/\.xlsx$/i.test(filename)) {
      await preflightZip(buffer);
      return await parseXlsx(buffer);
    }
  } catch (error) {
    // The parser message may quote a cell: only our own codes go out.
    const { message } = error as Error;
    throw new AppError(
      422,
      PARSE_ERRORS.test(message) ? message : 'unreadable_file',
      'Unreadable file',
    );
  }
  throw new AppError(422, 'unsupported_file', 'Send a .csv or .xlsx file');
}

export async function uploadImport(
  rt: Runtime,
  filename: string,
  buffer: Buffer,
  acknowledged: boolean,
): Promise<ImportUploadDto> {
  if (buffer.length > UPLOAD_LIMIT_BYTES) {
    throw new AppError(413, 'payload_too_large', 'The file exceeds 5 MB');
  }
  const sheets = (await readSheets(filename, buffer))
    .map((sheet) => ({
      ...sheet,
      rows: sheet.rows.filter((row) => row.some((value) => value.trim() !== '')),
    }))
    .filter((sheet) => sheet.rows.length > 0);
  if (sheets.length === 0) throw new AppError(422, 'empty_file', 'The file has no row');
  if (sheets.some((sheet) => sheet.rows.length > IMPORT_MAX_ROWS + 1)) {
    throw new AppError(422, 'too_many_rows', `${IMPORT_MAX_ROWS} rows at most per file`);
  }
  refuseSecretCells(filename, sheets, acknowledged);

  const id = randomUUID();
  const now = rt.clock.nowUtc();
  const expires_at = new Date(Date.parse(now) + IMPORT_TTL_MS).toISOString();
  await rt.gate.runExclusive(() => {
    rt.db.db
      .prepare(
        `INSERT INTO import_runs
           (id, filename, sheets_json, acknowledged, status, expires_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'uploaded', ?, ?, ?)`,
      )
      .run(
        id,
        filename.slice(0, 200),
        JSON.stringify(sheets),
        acknowledged ? 1 : 0,
        expires_at,
        now,
        now,
      );
  });
  const suggested_mapping: ImportUploadDto['suggested_mapping'] = {};
  (sheets[0]?.rows[0] ?? []).forEach((header, index) => {
    const column = columnOf(header);
    if (column && suggested_mapping[column] === undefined) suggested_mapping[column] = index;
  });
  return {
    import_id: id,
    expires_at,
    sheets: sheets.map((sheet) => ({
      name: sheet.name,
      headers: sheet.rows[0] ?? [],
      sample_rows: sheet.rows.slice(1, 6),
      rows: sheet.rows.length - 1,
    })),
    suggested_mapping,
  };
}

function load(rt: Runtime, id: string): Row {
  const row = rt.db.db.prepare('SELECT * FROM import_runs WHERE id = ?').get(id) as Row | undefined;
  if (!row) throw new AppError(404, 'not_found', 'No such import');
  return row;
}

function loadOpen(rt: Runtime, id: string): Row {
  const row = load(rt, id);
  if (row.status !== 'uploaded' && row.status !== 'preview') {
    throw new AppError(409, 'import_settled', `This import is already ${row.status}`);
  }
  if (row.expires_at <= rt.clock.nowUtc()) {
    throw new AppError(409, 'import_expired', 'This import expired: send the file again');
  }
  return row;
}

// ---------------------------------------------------------------------------
// Reading a row
// ---------------------------------------------------------------------------

const WORDS: Record<'environment' | 'kind' | 'level', Record<string, string>> = {
  environment: {
    prod: 'production',
    preproduction: 'staging',
    'pre production': 'staging',
    preprod: 'staging',
    recette: 'staging',
    dev: 'development',
    developpement: 'development',
    partage: 'shared',
  },
  kind: {
    '': 'api_key',
    'cle api': 'api_key',
    'api key': 'api_key',
    'jeton d acces': 'access_token',
    'access token': 'access_token',
    jeton: 'access_token',
    'client oauth': 'oauth_client',
    'oauth client': 'oauth_client',
    'secret de webhook': 'webhook_secret',
    'webhook secret': 'webhook_secret',
    'compte de service': 'service_account',
    'service account': 'service_account',
    autre: 'other',
  },
  level: { lecture: 'read', ecriture: 'write', administration: 'admin' },
};
const word = (kind: keyof typeof WORDS, value: string): string =>
  WORDS[kind][norm(value)] ?? value.trim().toLowerCase();

/** `2026-12-25`, or `25/12/2026` as spreadsheets show it in French. */
function date(value: string): string | undefined {
  const text = value.trim();
  const french = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(text);
  if (french) {
    return `${french[3]}-${String(french[2]).padStart(2, '0')}-${String(french[1]).padStart(2, '0')}`;
  }
  return text || undefined;
}

function permissions(value: string) {
  return value
    .split(/[|,\n]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const at = part.lastIndexOf(':');
      return at > 0
        ? { permission: part.slice(0, at).trim(), level: word('level', part.slice(at + 1)) }
        : { permission: part, level: 'read' };
    });
}

const slugify = (value: string): string =>
  fold(value)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);

type Created = ImportPreviewDto['new_entries'];

/** Finds a directory entry by short name, e-mail or displayed name; may create it. */
function resolver(rt: Runtime, createMissing: boolean, created: Created) {
  const { db } = rt.db;
  const find = (table: string, key: string, label: string, text: string): string | null => {
    const rows = db
      .prepare(
        `SELECT id FROM ${table} WHERE ${key} = @text OR ${key} = @lower OR fold(${label}) = @folded LIMIT 2`,
      )
      .all({ text, lower: text.toLowerCase(), folded: fold(text) }) as { id: string }[];
    return rows.length === 1 ? (rows[0]?.id ?? null) : null;
  };
  return {
    person: (text: string) =>
      text ? (find('people', 'email', 'display_name', text) ?? text) : undefined,
    team: (text: string): string => {
      const id = find('teams', 'slug', 'name', text);
      if (id || !createMissing || !slugify(text)) return id ?? text;
      created.teams.push(text);
      return createEntry(rt, 'teams', { slug: slugify(text), name: text }).id;
    },
    app: (text: string): string => {
      const id = find('apps', 'slug', 'label', text);
      if (id || !createMissing || !slugify(text)) return id ?? text;
      created.apps.push(text);
      return createEntry(rt, 'apps', { slug: slugify(text), label: text }).id;
    },
    project: (text: string, team: string): string => {
      const id = find('projects', 'slug', 'name', text);
      if (id || !createMissing || !slugify(text)) return id ?? text;
      created.projects.push(text);
      return createEntry(rt, 'projects', { slug: slugify(text), name: text, team }).id;
    },
  };
}

function process(rt: Runtime, run: Row, mapping: ImportMapping): ImportPreviewDto {
  const sheets = JSON.parse(run.sheets_json) as Sheet[];
  const sheet = mapping.sheet ? sheets.find((item) => item.name === mapping.sheet) : sheets[0];
  if (!sheet)
    throw new AppError(422, 'unknown_sheet', 'No such sheet', { sheet: ['unknown_sheet'] });
  const missing = (
    ['name', 'project', 'app', 'team', 'environment', 'permissions', 'issued_on'] as const
  ).filter((column) => mapping.columns[column] === undefined);
  if (missing.length > 0) {
    throw new AppError(
      422,
      'missing_columns',
      `Choose a column for: ${missing.join(', ')}`,
      Object.fromEntries(missing.map((column) => [`columns.${column}`, ['required']])),
    );
  }
  const preview: ImportPreviewDto = {
    import_id: run.id,
    status: 'preview',
    counts: { create: 0, skip: 0, invalid: 0 },
    new_entries: { teams: [], projects: [], apps: [] },
    rows: [],
  };

  sheet.rows.slice(1).forEach((cells, index) => {
    const text = (column: ImportColumn): string => {
      const position = mapping.columns[column];
      const value = position === undefined ? '' : (cells[position] ?? '').trim();
      // Undoes the protection against formulas that the CSV export adds.
      return /^'[=+\-@]/.test(value) ? value.slice(1) : value;
    };
    const line = { row_number: index + 2, name: text('name').slice(0, 120), errors: {} };
    const created: Created = { teams: [], projects: [], apps: [] };
    try {
      withRegistryMutation(rt, () => {
        const find = resolver(rt, mapping.create_missing, created);
        const team = find.team(text('team'));
        const input = parseGuarded(CredentialCreateSchema, {
          name: text('name'),
          project: find.project(text('project'), team),
          app: find.app(text('app')),
          team,
          owner: find.person(text('owner')),
          backup_owner: find.person(text('backup_owner')),
          kind: word('kind', text('kind')),
          environment: word('environment', text('environment')),
          usage_note: text('usage_note'),
          permissions: permissions(text('permissions')),
          version: {
            issued_on: date(text('issued_on')),
            expires_on: date(text('expires_on')),
            review_on: date(text('review_on')),
            no_expiry_reason: text('no_expiry_reason') || undefined,
            vault_url: text('vault_url') || undefined,
            key_hint: text('key_hint') || undefined,
          },
          acknowledge_not_secret: run.acknowledged === 1,
        });
        createCredential(rt, input);
      });
      for (const kind of ['teams', 'projects', 'apps'] as const) {
        preview.new_entries[kind].push(...created[kind]);
      }
      preview.counts.create += 1;
      preview.rows.push({ ...line, action: 'create' });
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      const action = error.code === 'name_taken' ? 'skip' : 'invalid';
      preview.counts[action] += 1;
      preview.rows.push({ ...line, action, errors: { ...error.fields, _: [error.code] } });
    }
  });
  return preview;
}

class Rollback extends Error {}

/** The preview is a real import that is undone: it cannot promise something else. */
export function previewImport(rt: Runtime, id: string, mapping: ImportMapping): ImportPreviewDto {
  const run = loadOpen(rt, id);
  let preview: ImportPreviewDto | null = null;
  try {
    runWithPrivateContext({ source: 'import' }, () =>
      withRegistryMutation(rt, () => {
        preview = process(rt, run, mapping);
        throw new Rollback();
      }),
    );
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
  rt.db.db
    .prepare(
      "UPDATE import_runs SET mapping_json = ?, preview_json = ?, status = 'preview', updated_at = ? WHERE id = ?",
    )
    .run(JSON.stringify(mapping), JSON.stringify(preview), rt.clock.nowUtc(), id);
  return preview as unknown as ImportPreviewDto;
}

export function readPreview(rt: Runtime, id: string): ImportPreviewDto {
  const run = load(rt, id);
  if (!run.preview_json) throw new AppError(409, 'preview_missing', 'Map the columns first');
  return { ...(JSON.parse(run.preview_json) as ImportPreviewDto), status: run.status };
}

export async function applyImport(rt: Runtime, id: string): Promise<ImportPreviewDto> {
  const run = loadOpen(rt, id);
  if (run.status !== 'preview' || !run.mapping_json || !run.preview_json) {
    throw new AppError(409, 'preview_missing', 'Map the columns first');
  }
  const promised = JSON.parse(run.preview_json) as ImportPreviewDto;
  if (promised.counts.create === 0) throw new AppError(409, 'nothing_to_import', 'No valid row');
  await createBackup(rt, 'pre_import');
  return runWithPrivateContext({ source: 'import' }, () =>
    withRegistryMutation(rt, (tx) => {
      const done = process(rt, run, JSON.parse(run.mapping_json as string) as ImportMapping);
      if (JSON.stringify(done.rows) !== JSON.stringify(promised.rows)) {
        throw new AppError(
          409,
          'preview_stale',
          'The registry changed since the preview: preview again',
        );
      }
      const applied: ImportPreviewDto = { ...done, status: 'applied' };
      tx.db
        .prepare(
          `UPDATE import_runs SET status = 'applied', sheets_json = '[]', preview_json = ?, updated_at = ?
            WHERE id = ?`,
        )
        .run(JSON.stringify(applied), tx.nowUtc, id);
      tx.audit({
        entity_type: 'import',
        entity_id: id,
        action: 'applied',
        after: { filename: run.filename, ...done.counts },
      });
      return applied;
    }),
  );
}

export function cancelImport(rt: Runtime, id: string): void {
  loadOpen(rt, id);
  rt.db.db
    .prepare(
      `UPDATE import_runs SET status = 'cancelled', sheets_json = '[]', preview_json = NULL, updated_at = ?
        WHERE id = ?`,
    )
    .run(rt.clock.nowUtc(), id);
}
