import { describe, expect, it } from 'vitest';
import { toolCatalog } from '../../src/mcp/catalog';
import { DEFAULT_LIMITS, runSandboxed, SandboxError } from '../../src/mcp/code-mode/sandbox';
import { declarations } from '../../src/mcp/code-mode/typescript';
import { defaultMcpPolicy } from '../../src/server/mcp/operations';

const fast = { ...DEFAULT_LIMITS, timeoutMs: 1_000 };

describe('Code Mode sandbox', () => {
  it('runs async code against the host API and returns the value and logs', async () => {
    const seen: unknown[] = [];
    const result = await runSandboxed(
      `const page = await blason.list_credentials({ page: 1 });
       console.log('clés', page.items.length);
       return page.items.map((key) => key.name);`,
      ['list_credentials'],
      async (name, args) => {
        seen.push({ name, args });
        return { items: [{ name: 'CI' }, { name: 'CD' }] };
      },
      fast,
    );
    expect(result).toEqual({
      ok: true,
      value: ['CI', 'CD'],
      logs: ['clés 2'],
      calls: 1,
    });
    expect(seen).toEqual([{ name: 'list_credentials', args: { page: 1 } }]);
  });

  it('gives the code no ambient capability', async () => {
    const result = await runSandboxed(
      `return [typeof require, typeof process, typeof fetch, typeof setTimeout, typeof globalThis.__dirname, Object.keys(blason)];`,
      ['get_credential'],
      async () => null,
      fast,
    );
    expect(result).toMatchObject({
      ok: true,
      value: ['undefined', 'undefined', 'undefined', 'undefined', 'undefined', ['get_credential']],
    });
  });

  it('exposes host errors as catchable codes only', async () => {
    const result = await runSandboxed(
      `try { await blason.get_credential({ id: 'x' }); } catch (error) { return [error.name, error.message]; }`,
      ['get_credential'],
      async () => {
        throw new SandboxError('not_found');
      },
      fast,
    );
    expect(result).toMatchObject({ ok: true, value: ['BlasonError', 'not_found'] });

    const leaked = await runSandboxed(
      `await blason.get_credential({});`,
      ['get_credential'],
      async () => {
        throw new Error('/secret/path/blason.sqlite');
      },
      fast,
    );
    expect(leaked).toMatchObject({ ok: false, error: 'BlasonError: request_failed' });
  });

  it('stops infinite loops, runaway calls, memory bombs and oversized results', async () => {
    expect(await runSandboxed('while (true) {}', [], async () => null, fast)).toMatchObject({
      ok: false,
      error: 'timeout',
    });
    expect(
      await runSandboxed('await new Promise(() => {});', [], async () => null, {
        ...fast,
        timeoutMs: 200,
      }),
    ).toMatchObject({ ok: false, error: 'timeout' });

    const calls = await runSandboxed(
      `for (let i = 0; i < 100; i++) await blason.list_credentials({});`,
      ['list_credentials'],
      async () => ({ items: [] }),
      fast,
    );
    expect(calls).toMatchObject({ ok: false, error: 'BlasonError: too_many_calls' });
    expect(calls.calls).toBe(DEFAULT_LIMITS.maxHostCalls + 1);

    const memory = await runSandboxed(
      `const a = []; while (true) a.push('x'.repeat(1 << 20));`,
      [],
      async () => null,
      { ...fast, timeoutMs: 5_000 },
    );
    expect(memory.ok).toBe(false);

    expect(
      await runSandboxed(`return 'x'.repeat(300 * 1024);`, [], async () => null, fast),
    ).toMatchObject({
      ok: false,
      error: 'result_too_large',
    });
  });

  it('isolates runs from each other', async () => {
    await runSandboxed('globalThis.leak = 42; return 1;', [], async () => null, fast);
    expect(
      await runSandboxed('return typeof globalThis.leak;', [], async () => null, fast),
    ).toMatchObject({
      ok: true,
      value: 'undefined',
    });
  });
});

describe('Code Mode declarations', () => {
  it('describes exactly the operations allowed by the policy as TypeScript', () => {
    const readOnly = declarations(toolCatalog(defaultMcpPolicy()));
    expect(readOnly).toContain('declare const blason: {');
    expect(readOnly).toContain('list_credentials(input');
    expect(readOnly).toContain('page_size?: number;');
    expect(readOnly).not.toContain('create_credential(');
    const withWrites = declarations(
      toolCatalog({ ...defaultMcpPolicy(), credentials_enabled: true }),
    );
    expect(withWrites).toContain('create_credential(');
    expect(withWrites).toContain('propose_batch(');
    expect(withWrites).toContain('(creates a proposal)');
    expect(withWrites).not.toContain('rotate_credential(');
  });
});
