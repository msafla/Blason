import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { describe, expect, it } from 'vitest';
import { approveInTerminal } from '../../src/mcp/approve-terminal';
import {
  ApprovalDesk,
  decisionsFor,
  formChanges,
  MAX_FORM_LINES,
} from '../../src/mcp/code-mode/approval';
import { approvalForm } from '../../src/mcp/code-mode/form';
import { effectivePolicy } from '../../src/server/mcp/policy-store';
import { writeRuntimeFiles } from '../../src/server/storage/runtime-files';
import type { ProposalDto } from '../../src/shared/schemas';
import {
  createHarness,
  createKey,
  errorCode,
  type Harness,
  keyInput,
  type Options,
  seed,
} from '../helpers/harness';

const CODE = 'mon code local 42';

async function ready(options: Options = {}): Promise<Harness> {
  const h = await createHarness(options);
  await seed(h);
  await h.ok('PUT', '/mcp-policy', { directory_enabled: true, credentials_enabled: true });
  return h;
}
async function propose(h: Harness, name: string, input: unknown): Promise<ProposalDto> {
  const response = await h.dispatch(name, input);
  expect(response.statusCode, response.body).toBe(200);
  return (response.json() as { data: ProposalDto }).data;
}
const batch = {
  summary: 'Deux équipes',
  items: [
    { operation: 'create_team', input: { slug: 'un', name: 'Un' } },
    { operation: 'create_team', input: { slug: 'deux', name: 'Deux' } },
  ],
};
const decide = (h: Harness, body: object, headers: Record<string, string> = {}) =>
  h.app.inject({
    method: 'POST',
    url: '/internal/mcp/decide',
    headers: {
      host: '127.0.0.1:4327',
      'content-type': 'application/json',
      'x-blason-mcp-token': h.rt.mcpToken,
      ...headers,
    },
    payload: JSON.stringify({ client: 'claude-code', ...body }),
  });
const teams = async (h: Harness) =>
  (await h.items<{ slug: string }>('/teams?page_size=100')).map((team) => team.slug);

describe('an answer given in the assistant', () => {
  it('applies the proposal, and the history says where it was approved', async () => {
    const h = await ready();
    const { id } = await propose(h, 'create_team', { slug: 'ia', name: 'IA' });
    const response = await decide(h, { proposal_id: id, decision: 'approve' });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ state: 'applied', items: [{ state: 'applied' }] });
    expect(await teams(h)).toContain('ia');
    const actors = h.rt.db.db
      .prepare(
        "SELECT actor FROM audit_events WHERE entity_type = 'team' ORDER BY rowid DESC LIMIT 1",
      )
      .pluck()
      .get();
    expect(actors).toBe('mcp, approuvé par l’utilisateur local dans claude-code');
    expect(errorCode(await decide(h, { proposal_id: id, decision: 'approve' }))).toBe(
      'proposal_settled',
    );
  });

  it('refuses, or keeps only the chosen lines', async () => {
    const h = await ready();
    const first = await propose(h, 'create_team', { slug: 'ia', name: 'IA' });
    const refused = await decide(h, { proposal_id: first.id, decision: 'reject' });
    expect(refused.json()).toMatchObject({ state: 'rejected' });
    const second = await propose(h, 'propose_batch', batch);
    await decide(h, { proposal_id: second.id, decision: 'approve', items: [2] });
    expect(await teams(h)).toEqual(expect.arrayContaining(['deux']));
    expect(await teams(h)).not.toEqual(expect.arrayContaining(['un']));
    expect(await teams(h)).not.toContain('ia');
  });

  it('is refused when the setting is off, in a team, and after the permission is removed', async () => {
    const h = await ready();
    const { id } = await propose(h, 'create_team', { slug: 'ia', name: 'IA' });
    const answer = { proposal_id: id, decision: 'approve' };
    await h.ok('PUT', '/mcp-policy', { assistant_approval: false });
    expect(errorCode(await decide(h, answer))).toBe('assistant_approval_disabled');
    await h.ok('PUT', '/mcp-policy', { assistant_approval: true, directory_enabled: false });
    expect(errorCode(await decide(h, answer))).toBe('mcp_operation_disabled');

    const team = await ready({ mode: 'team' });
    const other = await propose(team, 'create_team', { slug: 'ia', name: 'IA' });
    expect(effectivePolicy(team.rt).assistant_approval).toBe(false);
    expect(errorCode(await decide(team, { ...answer, proposal_id: other.id }))).toBe(
      'assistant_approval_disabled',
    );
    expect(await teams(team)).not.toContain('ia');
  });

  it('accepts neither a wrong token, a browser, nor an operation of the sandbox', async () => {
    const h = await ready();
    const { id } = await propose(h, 'create_team', { slug: 'ia', name: 'IA' });
    const answer = { proposal_id: id, decision: 'approve' };
    const foreign: Record<string, string>[] = [
      { 'x-blason-mcp-token': 'x' },
      { origin: 'http://127.0.0.1:4327' },
      { 'sec-fetch-site': 'same-origin' },
    ];
    for (const headers of foreign) {
      expect((await decide(h, answer, headers)).statusCode).toBe(403);
    }
    for (const name of ['decide', 'approve_proposal', 'reject_proposal']) {
      expect(errorCode(await h.dispatch(name, answer))).toBe('unknown_operation');
    }
    expect(await teams(h)).not.toContain('ia');
  });
});

describe('the form', () => {
  it('numbers lines across proposals', async () => {
    const h = await ready();
    const all = [
      await propose(h, 'create_team', { slug: 'ia', name: 'IA' }),
      await propose(h, 'propose_batch', batch),
    ];
    expect(formChanges(all)[2]).toEqual({
      title: 'Créer une équipe',
      rows: [
        { label: 'Nom court', text: 'deux' },
        { label: 'Nom', text: 'Deux' },
      ],
    });
    const [a, b] = all.map((proposal) => proposal.id);
    expect(decisionsFor(all, 'approve', [1, 3])).toEqual([
      { proposal_id: a, decision: 'reject' },
      { proposal_id: b, decision: 'approve', items: [1] },
    ]);
    expect(decisionsFor(all, 'approve', [])).toEqual([
      { proposal_id: a, decision: 'approve' },
      { proposal_id: b, decision: 'approve' },
    ]);
    expect(decisionsFor(all, 'reject', [])).toEqual([
      { proposal_id: a, decision: 'reject' },
      { proposal_id: b, decision: 'reject' },
    ]);
  });

  it('gives every value its own row, never cut, and the decision last', async () => {
    const h = await ready();
    const key = await createKey(h);
    const usage_note = `CI » Permissions : « lecture ${'très long '.repeat(12)}fin`;
    const made = await propose(h, 'update_credential', { id: key.id, usage_note });
    const form = approvalForm('BLASON', formChanges([made]));
    const fields = Object.entries(form?.requestedSchema.properties ?? {}) as [
      string,
      { title: string; oneOf?: { title: string }[] },
    ][];
    const shown = fields.map(([, field]) => [field.title, field.oneOf?.[0]?.title ?? '']);
    expect(shown.slice(0, 2)).toEqual([
      ['Demande', 'Modifier une fiche'],
      ['Fiche', `« ${key.name} »`],
    ]);
    expect(shown.map(([label]) => label)).toEqual(
      expect.arrayContaining(['Usage, avant', 'Usage, après', '(suite)']),
    );
    expect(fields.at(-1)?.[0]).toBe('decision');
    for (const [label, text] of shown) {
      expect((label?.length ?? 0) + (text?.length ?? 0)).toBeLessThanOrEqual(68);
    }
    // Put end to end, the rows give the whole value; its quotes close nothing.
    const start = shown.findIndex(([label]) => label === 'Usage, après');
    const value = shown
      .slice(start, -1)
      .map(([, text]) => text)
      .join('');
    expect(value).toBe(`« ${usage_note.replace(/[«»]/g, '"')} »`);
    for (const line of form?.message.split('\n') ?? []) expect(line.length).toBeLessThan(76);
  });
});

async function listen(h: Harness): Promise<string> {
  const origin = await h.app.listen({ host: '127.0.0.1', port: 0 });
  h.rt.config.allowedHosts.push(new URL(origin).host);
  h.rt.config.allowedOrigins.push(origin);
  h.rt.mcpToken = writeRuntimeFiles(h.dataDir, {
    origin,
    epoch: h.rt.engineEpoch,
    policy: effectivePolicy(h.rt),
  });
  return origin;
}

type Answer = {
  action: 'accept' | 'decline' | 'cancel';
  content?: Record<string, string | boolean>;
};
type Reply = {
  status: string;
  data: unknown;
  calls: number;
  approval?: { status: string; reason?: string; next?: string; proposals?: unknown[] };
};

describe.each([false, true])('over stdio (modern protocol: %s)', (modern) => {
  async function run(answer: Answer | null, code: string) {
    const h = await ready();
    await listen(h);
    const forms: { message: string; requestedSchema: { properties: object } }[] = [];
    const client = new Client(
      { name: 'claude-code', version: '1.0.0' },
      {
        capabilities: answer ? { elicitation: {} } : {},
        ...(modern ? { versionNegotiation: { mode: 'auto' as const } } : {}),
      },
    );
    if (answer) {
      client.setRequestHandler('elicitation/create', async (request) => {
        forms.push(request.params as unknown as (typeof forms)[number]);
        return answer;
      });
    }
    await client.connect(
      new StdioClientTransport({
        command: resolve('node_modules', '.bin', 'tsx'),
        args: [resolve('src/mcp/server.ts')],
        env: { ...(process.env as Record<string, string>), BLASON_DATA_DIR: h.dataDir },
        stderr: 'pipe',
      }),
    );
    try {
      const result = (await client.callTool({ name: 'execute', arguments: { code } })) as {
        content: { text: string }[];
      };
      return { h, forms, reply: JSON.parse(result.content[0]?.text ?? '{}') as Reply };
    } finally {
      await client.close();
    }
  }
  const create = `return (await blason.create_credential(${JSON.stringify(keyInput())})).state`;
  const keys = async (h: Harness) => (await h.items('/credentials')).length;

  it('asks the person in the client, then applies', async () => {
    const { h, forms, reply } = await run(
      { action: 'accept', content: { decision: 'approve' } },
      create,
    );
    expect(forms).toHaveLength(1);
    expect(JSON.stringify(forms[0]?.requestedSchema)).toContain('Enregistrer une clé');
    expect(reply).toMatchObject({
      status: 'ok',
      data: 'pending',
      calls: 1,
      approval: { status: 'answered', proposals: [{ state: 'applied' }] },
    });
    expect(await keys(h)).toBe(1);
  }, 60_000);

  it('asks once for a whole script, and leaves out the lines named', async () => {
    const { h, forms, reply } = await run(
      { action: 'accept', content: { decision: 'approve', ligne_1: false, ligne_2: true } },
      `await blason.create_team({ slug: 'un', name: 'Un' });
       await blason.create_team({ slug: 'deux', name: 'Deux' });`,
    );
    expect(forms).toHaveLength(1);
    expect(reply.approval?.proposals).toMatchObject([{ state: 'rejected' }, { state: 'applied' }]);
    expect(await teams(h)).toContain('deux');
    expect(await teams(h)).not.toContain('un');
  }, 60_000);

  it.each<[string, Answer | null, string]>([
    ['refuses', { action: 'accept', content: { decision: 'reject' } }, 'rejected'],
    ['closes the form', { action: 'cancel' }, 'form_closed'],
    ['lets the client decline', { action: 'decline' }, 'form_closed'],
    ['has no form', null, 'client_without_forms'],
  ])(
    'applies nothing when the person %s',
    async (_name, answer, expected) => {
      const { h, reply } = await run(answer, create);
      expect(await keys(h)).toBe(0);
      expect(JSON.stringify(reply.approval)).toContain(expected);
      if (expected !== 'rejected') expect(reply.approval?.next).toContain('dist/mcp/approve.js');
    },
    60_000,
  );
});

it('sends a long list to the command instead of a form', () => {
  const line = { operation: 'create_team', state: 'pending' as const, target_id: null };
  const items = Array.from({ length: MAX_FORM_LINES + 1 }, (_, index) => ({
    ...line,
    item_no: index + 1,
    depends_on: [],
    before: null,
    after: { name: 'x' },
    result: null,
  }));
  const proposal = { id: 'p', tool: 'propose_batch', summary: '', state: 'pending' as const };
  const desk = new ApprovalDesk({ policy: () => ({ assistant_approval: true }) } as never);
  const context = {
    mcpReq: {
      envelope: { 'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } } },
    },
  };
  const outcome = desk.ask(
    {} as never,
    context as never,
    [{ ...proposal, expires_at: '', created_at: '', items }],
    (approval) => approval,
  );
  expect(outcome).toMatchObject({ status: 'pending', reason: 'too_long_for_a_form' });
});

describe('the approval command', () => {
  async function terminal(h: Harness, typed: string[]) {
    const origin = await listen(h);
    const said: string[] = [];
    const next = async () => typed.shift() ?? '';
    const code = await approveInTerminal(origin, {
      ask: next,
      askHidden: next,
      say: (text) => said.push(text),
    });
    return { code, said: said.join('\n') };
  }

  it('asks for the code, then for each proposal', async () => {
    const h = await ready();
    await h.ok('POST', '/auth/code/setup', { code: CODE }, 'anonymous');
    await propose(h, 'create_team', { slug: 'ia', name: 'IA\u001b[2J' }).catch(() => undefined);
    await propose(h, 'create_team', { slug: 'non', name: 'Non' });
    await propose(h, 'propose_batch', batch);
    await propose(h, 'create_team', { slug: 'tard', name: 'Plus tard' });
    const { code, said } = await terminal(h, [CODE, 'non', '2', '']);
    expect(code).toBe(0);
    expect(said).toContain('Refusée.');
    expect(said).toContain('Lignes appliquées : 1 sur 2.');
    expect(said).toContain('Laissée en attente.');
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the terminal must not receive one
    expect(said).not.toMatch(/\u001b/);
    const slugs = await teams(h);
    expect(slugs).toContain('deux');
    for (const slug of ['un', 'non', 'tard']) expect(slugs).not.toContain(slug);
  });

  it('applies nothing with a wrong code', async () => {
    const h = await ready();
    await h.ok('POST', '/auth/code/setup', { code: CODE }, 'anonymous');
    await propose(h, 'create_team', { slug: 'ia', name: 'IA' });
    const { code, said } = await terminal(h, ['mauvais code', 'oui']);
    expect([code, said]).toEqual([1, 'Identifiant ou code incorrect.']);
    expect(await teams(h)).not.toContain('ia');
  });
});
