import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import type {
  AuditDto,
  CredentialDto,
  ImportPreviewDto,
  ImportUploadDto,
} from '../../src/shared/schemas';
import { sendFile } from '../helpers/files';
import { createHarness, createKey, errorCode, type Harness, seed } from '../helpers/harness';

const HEADERS =
  'Nom;Projet;Application;Équipe;Responsable;Type;Environnement;Permissions;Date d’émission;Date de péremption;Coffre';
const GOOD =
  'CI;Site vitrine;GitHub;Plateforme;alice@example.org;jeton d’accès;prod;contents:écriture, packages;20/01/2026;20/01/2027;https://vault.example.org/ci';

async function ready(): Promise<Harness> {
  const h = await createHarness();
  await seed(h);
  return h;
}
async function upload(
  h: Harness,
  name: string,
  content: string | Buffer,
): Promise<ImportUploadDto> {
  const response = await sendFile(h, name, content);
  expect(response.statusCode, response.body).toBe(201);
  return response.json() as ImportUploadDto;
}
const map = (h: Harness, file: ImportUploadDto, extra: object = {}) =>
  h.ok<ImportPreviewDto>('PUT', `/imports/${file.import_id}/mapping`, {
    columns: file.suggested_mapping,
    ...extra,
  });

describe('import', () => {
  it('recognises French headers and dates, previews, then creates', async () => {
    const h = await ready();
    const file = await upload(h, 'clés.csv', `${HEADERS}\n${GOOD}\n`);
    expect(Object.keys(file.suggested_mapping)).toHaveLength(11);
    const preview = await map(h, file);
    expect(preview.counts).toEqual({ create: 1, skip: 0, invalid: 0 });
    expect(await h.items('/credentials')).toEqual([]);
    await h.ok('POST', `/imports/${file.import_id}/apply`);
    const [key] = await h.items<CredentialDto>('/credentials');
    expect(key).toMatchObject({
      name: 'CI',
      kind: 'access_token',
      environment: 'production',
      owner: { email: 'alice@example.org' },
      permissions: [
        { permission: 'contents', level: 'write' },
        { permission: 'packages', level: 'read' },
      ],
      current_version: { issued_on: '2026-01-20', expires_on: '2027-01-20' },
    });
    const [event] = await h.items<AuditDto>(`/credentials/${key?.id}/audit-events`);
    expect(event?.source).toBe('import');
    expect((await h.items<{ reason: string }>('/backups')).map((item) => item.reason)).toEqual([
      'pre_import',
    ]);
    expect(errorCode(await h.call('POST', `/imports/${file.import_id}/apply`))).toBe(
      'import_settled',
    );
  });

  it('names each bad row, skips known names and imports the rest', async () => {
    const h = await ready();
    const row = (name: string, change: (cells: string[]) => void) => {
      const cells = GOOD.split(';');
      cells[0] = name;
      change(cells);
      return cells.join(';');
    };
    await createKey(h, { name: 'CI' });
    const content = [
      HEADERS,
      GOOD,
      row('sans date', (cells) => {
        cells[9] = '';
      }),
      row('mauvaise date', (cells) => {
        cells[9] = '31/02/2027';
      }),
      row('projet inconnu', (cells) => {
        cells[1] = 'Autre';
      }),
      row('bonne', () => undefined),
    ].join('\n');
    const file = await upload(h, 'a.csv', content);
    const preview = await map(h, file);
    expect(preview.rows.map((item) => [item.row_number, item.action])).toEqual([
      [2, 'skip'],
      [3, 'invalid'],
      [4, 'invalid'],
      [5, 'invalid'],
      [6, 'create'],
    ]);
    expect(Object.keys(preview.rows[3]?.errors ?? {})).toContain('project');
    const wider = await map(h, file, { create_missing: true });
    expect(wider.counts.create).toBe(2);
    expect(wider.new_entries.projects).toEqual(['Autre']);
  });

  it('refuses to apply a preview that is no longer true', async () => {
    const h = await ready();
    const file = await upload(h, 'a.csv', `${HEADERS}\n${GOOD}\n`);
    await map(h, file);
    await createKey(h, { name: 'CI' });
    expect(errorCode(await h.call('POST', `/imports/${file.import_id}/apply`))).toBe(
      'preview_stale',
    );
    expect(await h.items('/credentials')).toHaveLength(1);
  });

  it('reads XLSX, real date cells included, and never runs a formula', async () => {
    const h = await ready();
    const workbook = new ExcelJS.Workbook();
    const cells: unknown[] = GOOD.split(';');
    cells[8] = new Date('2026-01-20T00:00:00Z');
    cells[9] = { formula: 'DATE(2027,1,20)', result: new Date('2027-01-20T00:00:00Z') };
    workbook.addWorksheet('Clés').addRows([HEADERS.split(';'), cells]);
    const response = await sendFile(h, 'a.xlsx', Buffer.from(await workbook.xlsx.writeBuffer()));
    if (response.statusCode === 201) {
      expect((await map(h, response.json() as ImportUploadDto)).counts.create).toBe(1);
    } else {
      expect(errorCode(response)).toMatch(/formula/);
    }
    cells[9] = new Date('2027-01-20T00:00:00Z');
    workbook.addWorksheet('Sans formule').addRows([HEADERS.split(';'), cells]);
    workbook.removeWorksheet('Clés');
    const plain = await upload(h, 'b.xlsx', Buffer.from(await workbook.xlsx.writeBuffer()));
    expect((await map(h, plain)).counts).toEqual({ create: 1, skip: 0, invalid: 0 });
  });

  it('refuses oversized, unreadable and expired files', async () => {
    const h = await ready();
    expect((await sendFile(h, 'a.csv', 'x'.repeat(6 * 1024 * 1024))).statusCode).toBe(413);
    expect(errorCode(await sendFile(h, 'a.csv', Buffer.from([0xff, 0xfe, 0x00])))).toBe(
      'unreadable_file',
    );
    expect(errorCode(await sendFile(h, 'a.csv', ''))).toBe('empty_file');
    const file = await upload(h, 'a.csv', `${HEADERS}\n${GOOD}\n`);
    h.clock.advance(48 * 3_600_000);
    await h.tick();
    expect(
      errorCode(
        await h.call('PUT', `/imports/${file.import_id}/mapping`, {
          columns: file.suggested_mapping,
        }),
      ),
    ).toMatch(/import_(expired|settled)/);
    expect(h.rt.db.db.prepare('SELECT sheets_json FROM import_runs').get()).toEqual({
      sheets_json: '[]',
    });
  });
});

describe('exports', () => {
  it('CSV comes back identical through the import, and carries no formula', async () => {
    const h = await ready();
    await createKey(h, { name: '=HYPERLINK("https://evil.test")', usage_note: '+33 ; "note"' });
    await createKey(
      h,
      { name: 'Sans fin', permissions: [{ permission: 'a:b', level: 'admin' }] },
      { expires_on: null, review_on: '2027-02-01', no_expiry_reason: 'Imposé' },
    );
    const csv = (await h.call('GET', '/exports/credentials.csv')).body;
    expect(csv).toContain(`"'=HYPERLINK(""https://evil.test"")"`);
    expect(csv).not.toMatch(/(^|;)"?[=+@]/m);
    const other = await ready();
    const file = await upload(other, 'export.csv', csv);
    expect((await map(other, file)).counts).toEqual({ create: 2, skip: 0, invalid: 0 });
    await other.ok('POST', `/imports/${file.import_id}/apply`);
    const facts = async (harness: Harness) =>
      (await harness.items<CredentialDto>('/credentials')).map((key) => [
        key.name,
        key.usage_note,
        key.kind,
        key.environment,
        key.permissions,
        key.due_on,
        key.owner?.email,
        key.current_version?.no_expiry_reason,
      ]);
    expect(await facts(other)).toEqual(await facts(h));
  });

  it('calendar has one all-day event per live key, in valid lines', async () => {
    const h = await ready();
    await createKey(h, {
      name: 'Clé, avec ; ponctuation \\ et un nom assez long pour être replié sur deux lignes',
    });
    const gone = await createKey(h, { name: 'Partie' });
    await h.ok('DELETE', `/credentials/${gone.id}`);
    const response = await h.call('GET', '/exports/calendar.ics');
    expect(response.headers['content-type']).toContain('text/calendar');
    const lines = response.body.split('\r\n');
    expect(lines.filter((line) => line === 'BEGIN:VEVENT')).toHaveLength(1);
    expect(lines).toContain('DTSTART;VALUE=DATE:20270120');
    expect(lines).toContain('DTEND;VALUE=DATE:20270121');
    expect(Math.max(...lines.map((line) => Buffer.byteLength(line)))).toBeLessThanOrEqual(75);
    expect(response.body.replaceAll('\r\n ', '')).toContain('Clé\\, avec \\; ponctuation \\\\ et');
  });
});
