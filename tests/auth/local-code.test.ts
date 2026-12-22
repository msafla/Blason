import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createHarness, errorCode, type Harness } from '../helpers/harness';

const CODE = 'mon code local 42';
const cookieOf = (response: { cookies: { name: string; value: string }[] }) =>
  `blason_session=${response.cookies.find((cookie) => cookie.name === 'blason_session')?.value}`;
const setup = (h: Harness, code = CODE) =>
  h.call('POST', '/auth/code/setup', { code }, 'anonymous');
const login = (h: Harness, code = CODE) =>
  h.call('POST', '/auth/code/login', { code }, 'anonymous');

describe('local code', () => {
  it('is chosen once, hashed, and opens a session', async () => {
    const h = await createHarness();
    const config = async () => (await h.call('GET', '/auth/config', undefined, 'anonymous')).json();
    expect(await config()).toEqual({ mode: 'code', setup_required: true, providers: [] });
    expect((await setup(h, 'dix lettre')).statusCode).toBe(200);
    expect(await config()).toMatchObject({ setup_required: false });
    expect((await setup(h)).statusCode).toBe(409);
  });

  it('refuses fewer than 10 characters', async () => {
    const h = await createHarness();
    expect((await setup(h, '123456789')).statusCode).toBe(422);
  });

  it('is stored nowhere in clear', async () => {
    const h = await createHarness();
    const response = await setup(h);
    expect(response.statusCode).toBe(200);
    expect(response.cookies[0]).toMatchObject({
      httpOnly: true,
      sameSite: 'Lax',
      maxAge: 12 * 3600,
    });
    expect(await h.ok('GET', '/auth/me', undefined, { cookie: cookieOf(response) })).toMatchObject({
      role: 'admin',
      via: 'session',
    });
    await h.close();
    expect(readFileSync(join(h.dataDir, 'auth.sqlite')).includes(CODE)).toBe(false);
  });

  it('locks for 15 minutes after five failures, even with the right code', async () => {
    const h = await createHarness();
    await setup(h);
    for (let i = 0; i < 5; i += 1) expect((await login(h, 'mauvais code')).statusCode).toBe(401);
    const locked = await login(h);
    expect(locked.statusCode).toBe(429);
    expect(locked.body).not.toContain(CODE);
  });

  it('closes the other sessions when it changes', async () => {
    const h = await createHarness();
    const first = cookieOf(await setup(h));
    const second = cookieOf(await login(h));
    const changed = await h.call(
      'POST',
      '/auth/code/change',
      { code: CODE, new_code: 'un autre code 43' },
      { cookie: second },
    );
    expect(changed.statusCode, changed.body).toBe(200);
    for (const cookie of [first, second]) {
      expect((await h.call('GET', '/summary', undefined, { cookie })).statusCode).toBe(401);
    }
    expect(
      (await h.call('GET', '/summary', undefined, { cookie: cookieOf(changed) })).statusCode,
    ).toBe(200);
    expect((await login(h)).statusCode).toBe(401);
    expect((await login(h, 'un autre code 43')).statusCode).toBe(200);
  });

  it('is asked again to approve an AI proposal after 15 minutes', async () => {
    const h = await createHarness();
    const cookie = cookieOf(await setup(h));
    await h.ok('PUT', '/mcp-policy', { directory_enabled: true }, { cookie });
    const made = (await h.dispatch('create_team', { slug: 'ia', name: 'IA' })).json() as {
      data: { id: string };
    };
    const approve = () => h.call('POST', `/mcp-proposals/${made.data.id}/approve`, {}, { cookie });
    // Sixteen minutes later, as the session store sees it.
    const old = new Date(Date.now() - 16 * 60_000);
    h.store?.confirmSession(cookie.split('=')[1] as string, old);
    expect(errorCode(await approve())).toBe('code_required');
    expect(
      (await h.call('POST', '/auth/code/confirm', { code: 'mauvais' }, { cookie })).statusCode,
    ).toBe(401);
    expect(
      (await h.call('POST', '/auth/code/confirm', { code: CODE }, { cookie })).statusCode,
    ).toBe(200);
    expect((await approve()).statusCode).toBe(200);
  });
});

describe('open mode', () => {
  it('refuses every AI write and every approval', async () => {
    const h = await createHarness({ mode: 'open' });
    await h.ok('PUT', '/mcp-policy', { directory_enabled: true }, 'anonymous');
    const response = await h.dispatch('create_team', { slug: 'ia', name: 'IA' });
    expect([response.statusCode, errorCode(response)]).toEqual([403, 'mcp_operation_disabled']);
    expect((await h.dispatch('list_teams')).statusCode).toBe(200);
    expect(
      errorCode(
        await h.call(
          'POST',
          '/mcp-proposals/8a4d2c7b-3f3e-4c58-8a53-5b0e6d1f7c22/approve',
          {},
          'anonymous',
        ),
      ),
    ).toBe('mcp_writes_disabled');
  });
});
