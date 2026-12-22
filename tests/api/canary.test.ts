import { spawnSync } from 'node:child_process';
import ExcelJS from 'exceljs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { patternOf, ROUTES, type RouteDef } from '../../src/server/api/table';
import { WRITE_NAMES, WRITE_OPERATIONS } from '../../src/server/mcp/operations';
import { sendFile } from '../helpers/files';
import {
  createHarness,
  createKey,
  errorCode,
  filesContaining,
  type Harness,
  random,
  seed,
} from '../helpers/harness';
import { FORMATS } from '../helpers/keys';

const next = random(1);
const CANARY = FORMATS.github?.(next) as string;
const SUSPECT = FORMATS.unknown?.(next) as string;
const ID = '8a4d2c7b-3f3e-4c58-8a53-5b0e6d1f7c22';

let stderr = '';
const original = process.stderr.write.bind(process.stderr);
beforeEach(() => {
  stderr = '';
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;
});
afterEach(() => {
  process.stderr.write = original;
});

type Json = {
  type?: string | string[];
  properties?: Record<string, Json>;
  items?: Json;
  anyOf?: Json[];
  oneOf?: Json[];
};

/** One value per text field of a schema, with the canary at that place. */
function placements(schema: Json, value: string): unknown[] {
  const variants = schema.anyOf ?? schema.oneOf;
  if (variants) return variants.flatMap((item) => placements(item, value));
  if (schema.type === 'object') {
    return Object.entries(schema.properties ?? {}).flatMap(([name, item]) =>
      placements(item, value).map((inner) => ({ [name]: inner })),
    );
  }
  if (schema.type === 'array') return placements(schema.items ?? {}, value).map((inner) => [inner]);
  if (schema.type === 'string' || schema.type === undefined) return [value];
  return [];
}
const jsonOf = (schema: z.ZodType) =>
  z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Json;

function assertNoTrace(h: Harness, answers: string[], values: string[]): void {
  h.rt.db.db.pragma('wal_checkpoint(PASSIVE)');
  for (const value of values) {
    expect(filesContaining(h.dataDir, value)).toEqual([]);
    expect(answers.filter((answer) => answer.includes(value))).toEqual([]);
    expect(stderr).not.toContain(value);
  }
}

describe('A1: a pasted key is refused and written nowhere', () => {
  it('in every text field of every API route', async () => {
    const h = await createHarness();
    await seed(h);
    const answers: string[] = [];
    let tried = 0;
    const defs = (Object.entries(ROUTES) as [string, RouteDef][]).filter(
      ([id, def]) => def.level !== 'public' && !id.startsWith('auth.code.'),
    );
    for (const [id, def] of defs) {
      const path = patternOf(def).replace(':id', ID).replace(':no', '1');
      for (const value of [CANARY, SUSPECT]) {
        const expected = value === CANARY ? 'secret_detected' : 'secret_suspected';
        for (const body of def.body ? placements(jsonOf(def.body), value) : []) {
          const response = await h.call(def.method, path, body);
          answers.push(response.body, JSON.stringify(response.headers));
          tried += 1;
          const link = /vault_url|console_url/.test(JSON.stringify(body));
          if (link && value === SUSPECT) expect(response.statusCode).toBe(422);
          else
            expect([id, body && Object.keys(body)[0], errorCode(response)]).toEqual([
              id,
              body && Object.keys(body)[0],
              expected,
            ]);
        }
        for (const name of Object.keys(def.query ? (jsonOf(def.query).properties ?? {}) : {})) {
          const response = await h.call(def.method, `${path}?${name}=${value}`);
          answers.push(response.body);
          tried += 1;
          expect([id, name, errorCode(response)]).toEqual([id, name, expected]);
        }
        // Property names and header values are inputs too.
        if (def.body) {
          const response = await h.call(def.method, path, { [value]: 1 });
          answers.push(response.body);
          expect(errorCode(response)).toBe(expected);
        }
      }
    }
    expect(tried).toBeGreaterThan(200);
    const created = await h.call(
      'POST',
      '/teams',
      { slug: 'x', name: 'X' },
      {},
      { 'idempotency-key': CANARY },
    );
    answers.push(created.body);
    assertNoTrace(h, answers, [CANARY, SUSPECT]);
  });

  it('in every text field of every MCP operation, alone and in a batch', async () => {
    const h = await createHarness();
    await seed(h);
    await h.ok('PUT', '/mcp-policy', {
      directory_enabled: true,
      credentials_enabled: true,
      rotation_enabled: true,
      alerts_enabled: true,
    });
    const answers: string[] = [];
    h.rt.mcpLimiter.check = () => undefined;
    for (const name of WRITE_NAMES) {
      for (const input of placements(jsonOf(WRITE_OPERATIONS[name].input), CANARY)) {
        const alone = await h.dispatch(name, input);
        const batch = await h.dispatch('propose_batch', {
          summary: 'Lot',
          items: [{ operation: name, input }],
        });
        answers.push(alone.body, batch.body);
        expect([name, errorCode(alone), errorCode(batch)]).toEqual([
          name,
          'secret_detected',
          'secret_detected',
        ]);
      }
    }
    for (const input of [
      { summary: CANARY, items: [] },
      { summary: 'x', items: [{ operation: CANARY, input: {} }] },
      { summary: 'x', items: [{ operation: 'create_team', [CANARY]: 1 }] },
      { summary: 'x', [CANARY]: 1, items: [] },
    ]) {
      const response = await h.dispatch('propose_batch', input);
      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      answers.push(response.body);
    }
    answers.push(
      (await h.dispatch('search', { query: CANARY })).body,
      (await h.dispatch(CANARY)).body,
    );
    expect(await h.items('/mcp-proposals')).toEqual([]);
    assertNoTrace(h, answers, [CANARY]);
  });

  it('in every cell of a CSV or XLSX file, in its name and in an unread sheet', async () => {
    const h = await createHarness();
    await seed(h);
    const headers = ['nom', 'projet', 'coffre', 'commentaire libre'];
    const answers: string[] = [];
    for (const value of [CANARY, SUSPECT]) {
      for (let column = 0; column < headers.length; column += 1) {
        const row = ['A', 'site-vitrine', 'https://v.example/x', 'ok'];
        row[column] = value;
        const response = await sendFile(h, 'a.csv', `${headers.join(';')}\n${row.join(';')}\n`);
        answers.push(response.body);
        expect(errorCode(response)).toBe(value === CANARY ? 'secret_detected' : 'secret_suspected');
      }
    }
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Clés').addRows([headers, ['A', 'b', '', '']]);
    workbook.addWorksheet('Brouillon').addRows([['x'], [CANARY]]);
    const xlsx = await sendFile(h, 'a.xlsx', Buffer.from(await workbook.xlsx.writeBuffer()));
    expect(errorCode(xlsx)).toBe('secret_detected');
    const named = await sendFile(h, `${CANARY}.csv`, 'a;b\n1;2\n');
    expect(errorCode(named)).toBe('secret_detected');
    answers.push(xlsx.body, named.body);
    assertNoTrace(h, answers, [CANARY, SUSPECT]);
  });

  it('lets a person lift a suspicion, never a known format', async () => {
    const h = await createHarness();
    const ids = await seed(h);
    const patch = (description: string, revision: number) =>
      h.call('PATCH', `/projects/${ids.project}`, {
        revision,
        description,
        acknowledge_not_secret: true,
      });
    expect((await patch(SUSPECT, 0)).statusCode).toBe(200);
    expect(errorCode(await patch(CANARY, 1))).toBe('secret_detected');
    await createKey(h, { usage_note: 'Serveur 2' });
  });
});

it('no key-shaped text lives in the repository', () => {
  const found = spawnSync(
    'grep',
    [
      '-rIlE',
      'ghp_[A-Za-z0-9]{36}|sk_live_[A-Za-z0-9]{20}|xoxb-[0-9]{8}',
      'src',
      'tests',
      'scripts',
    ],
    { encoding: 'utf8' },
  );
  expect(found.stdout.trim()).toBe('');
});
