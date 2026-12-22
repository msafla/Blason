import { describe, expect, it } from 'vitest';
import type { AuditDto, CredentialDto } from '../../src/shared/schemas';
import {
  createHarness,
  createKey,
  errorCode,
  type Harness,
  keyInput,
  seed,
  TODAY,
} from '../helpers/harness';

async function ready(): Promise<Harness> {
  const h = await createHarness();
  await seed(h);
  return h;
}

describe('creating a key', () => {
  it('answers like the example of the specification', async () => {
    const h = await ready();
    const key = await createKey(
      h,
      {},
      { issued_on: '2026-09-26', expires_on: '2026-12-25', key_hint: 'x9Qf' },
    );
    expect(key).toMatchObject({
      revision: 0,
      status: 'critical',
      days_left: 3,
      due_on: '2026-12-25',
      current_version: { version_no: 1, state: 'current', key_hint: 'x9Qf' },
      project: { slug: 'site-vitrine' },
      owner: { email: 'alice@example.org' },
    });
    expect(key.next_actions).toEqual(expect.arrayContaining(['rotate', 'update_version']));
  });

  it('accepts identifiers as well as short names', async () => {
    const h = await createHarness();
    const ids = await seed(h);
    const key = await createKey(h, {
      project: ids.project,
      app: ids.app,
      team: ids.team,
      owner: ids.owner,
    });
    expect(key.project.id).toBe(ids.project);
  });

  it('explains each refusal with a stable code and the field', async () => {
    const h = await ready();
    const attempt = async (extra: object, version: object = {}) => {
      const response = await h.call(
        'POST',
        '/credentials',
        keyInput(extra as never, version as never),
      );
      const { error } = response.json() as {
        error: { code: string; fields: Record<string, string[]> };
      };
      return [response.statusCode, error.code, Object.keys(error.fields)[0]];
    };
    expect(await attempt({}, { expires_on: undefined })).toEqual([
      422,
      'expiry_required',
      'expires_on',
    ]);
    expect(await attempt({}, { expires_on: undefined, review_on: '2027-01-01' })).toEqual([
      422,
      'expiry_required',
      'expires_on',
    ]);
    expect(await attempt({}, { review_on: '2027-01-01', no_expiry_reason: 'r' })).toEqual([
      422,
      'validation_error',
      'review_on',
    ]);
    expect(await attempt({}, { expires_on: '2026-01-01' })).toEqual([
      422,
      'validation_error',
      'expires_on',
    ]);
    expect(await attempt({}, { issued_on: '2026-12-23' })).toEqual([
      422,
      'validation_error',
      'issued_on',
    ]);
    expect(await attempt({}, { expires_on: '2027-02-29' })).toEqual([
      422,
      'validation_error',
      'version.expires_on',
    ]);
    expect(await attempt({ project: 'inconnu' })).toEqual([422, 'unknown_reference', 'project']);
    expect(await attempt({ owner: 'x@example.org' })).toEqual([422, 'unknown_reference', 'owner']);
    expect(await attempt({ backup_owner: 'alice@example.org' })).toEqual([
      422,
      'validation_error',
      'backup_owner',
    ]);
    expect(await attempt({ permissions: [] })).toEqual([422, 'validation_error', 'permissions']);
    for (const vault_url of [
      'javascript:alert(1)',
      'http://v.example',
      'https://user:pw@v.example',
      'data:text/html,x',
      'file:///etc',
    ]) {
      expect((await attempt({}, { vault_url }))[2]).toBe('version.vault_url');
    }
    await createKey(h);
    expect(await attempt({})).toEqual([409, 'name_taken', 'name']);
  });

  it('replays the same Idempotency-Key and refuses other content', async () => {
    const h = await ready();
    const send = (body: object, as = {}) =>
      h.call('POST', '/credentials', body, as, { 'idempotency-key': 'abc' });
    const first = await send(keyInput());
    const again = await send(keyInput());
    expect(again.statusCode).toBe(201);
    expect(again.json()).toEqual(first.json());
    expect(errorCode(await send(keyInput({ name: 'Autre' })))).toBe('idempotency_conflict');
    expect((await h.items('/credentials')).length).toBe(1);
    h.clock.advance(25 * 3_600_000);
    expect((await send(keyInput({ name: 'Autre' }))).statusCode).toBe(201);
  });
});

describe('computed status', () => {
  it('follows the order of the specification', async () => {
    const h = await ready();
    const status = async (name: string, version: Record<string, unknown>) =>
      (await createKey(h, { name }, version)).status;
    expect(await status('a', { expires_on: '2026-12-21' })).toBe('expired');
    expect(await status('b', { expires_on: TODAY })).toBe('critical');
    expect(await status('c', { expires_on: '2026-12-29' })).toBe('critical');
    expect(await status('d', { expires_on: '2026-12-30' })).toBe('expiring');
    expect(await status('e', { expires_on: '2027-01-21' })).toBe('expiring');
    expect(await status('f', { expires_on: '2027-01-22' })).toBe('valid');
    const never = { expires_on: null, no_expiry_reason: 'Imposé par le fournisseur' };
    expect(await status('g', { ...never, review_on: '2027-06-01' })).toBe('no_expiry');
    expect(await status('h', { ...never, review_on: '2027-01-10' })).toBe('expiring');
    const names = (await h.items<CredentialDto>('/credentials')).map((key) => key.name);
    expect(names.slice(0, 4)).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('filters', () => {
  it('combines them, ignores accents, and hides closed and deleted entries', async () => {
    const h = await ready();
    const key = await createKey(h);
    await createKey(h, {
      name: 'Sans responsable',
      owner: null,
      environment: 'staging',
      permissions: [{ permission: 'x', level: 'admin' }],
    });
    const gone = await createKey(h, { name: 'Supprimée' });
    await h.ok('DELETE', `/credentials/${gone.id}`);
    const names = async (query: string) =>
      (await h.items<CredentialDto>(`/credentials?${query}`)).map((item) => item.name);
    expect(await names('search=deploiement')).toEqual(['Déploiement CI']);
    expect(await names('unowned=true')).toEqual(['Sans responsable']);
    expect(await names('level=admin&environment=staging')).toEqual(['Sans responsable']);
    expect(await names('owner=ALICE@example.org')).toEqual(['Déploiement CI']);
    expect(await names('due_before=2027-01-19')).toEqual([]);
    expect(await names('due_after=2027-01-20&app=github&project=site-vitrine')).toHaveLength(2);
    expect(await names('status=deleted')).toEqual(['Supprimée']);
    expect(await names('no_expiry=true')).toEqual([]);
    expect(key.unowned).toBe(false);
    await h.ok('PATCH', `/people/${key.owner?.id}`, { status: 'left', revision: 0 });
    expect(await names('unowned=true')).toHaveLength(2);
  });
});

describe('rotation', () => {
  it('keeps both keys, then waits for the old one to be revoked', async () => {
    const h = await ready();
    const key = await createKey(h, {}, { vault_url: 'op://ci/github' });
    const rotated = await h.ok<CredentialDto>('POST', `/credentials/${key.id}/rotate`, {
      revision: 0,
      version: { issued_on: TODAY, expires_on: '2027-03-22' },
      previous: { action: 'supersede', revoke_by: '2026-12-24' },
    });
    expect(rotated).toMatchObject({
      revision: 1,
      status: 'valid',
      revoke_pending: true,
      current_version: { version_no: 2, vault_url: 'op://ci/github' },
    });
    const refused = await h.call('POST', `/credentials/${key.id}/close`, { revision: 1 });
    expect(errorCode(refused)).toBe('version_not_revoked');
    const revoked = await h.ok<CredentialDto>('POST', `/credentials/${key.id}/versions/1/revoke`, {
      revision: 1,
      revoked_on: TODAY,
    });
    expect(revoked).toMatchObject({ revoke_pending: false, status: 'valid' });
    const versions = await h.items<{ state: string }>(`/credentials/${key.id}/versions`);
    expect(versions.map((version) => version.state)).toEqual(['current', 'revoked']);
  });

  it('asks what happens to the key in service', async () => {
    const h = await ready();
    const key = await createKey(h);
    const response = await h.call('POST', `/credentials/${key.id}/rotate`, {
      revision: 0,
      version: { issued_on: TODAY, expires_on: '2027-03-22' },
    });
    expect((response.json() as { error: { fields: object } }).error.fields).toHaveProperty(
      'previous',
    );
  });

  it('A6: of two simultaneous rotations, one succeeds and the other conflicts', async () => {
    const h = await ready();
    const key = await createKey(h);
    const rotate = () =>
      h.call('POST', `/credentials/${key.id}/rotate`, {
        revision: 0,
        version: { issued_on: TODAY, expires_on: '2027-03-22' },
        previous: { action: 'revoked', revoked_on: TODAY },
      });
    const answers = await Promise.all([rotate(), rotate()]);
    expect(answers.map((answer) => answer.statusCode).sort()).toEqual([200, 409]);
    expect(answers.map(errorCode)).toContain('revision_conflict');
    expect(await h.items(`/credentials/${key.id}/versions`)).toHaveLength(2);
  });
});

describe('delete, create again, restore', () => {
  it('A20: deleting frees the name; restoring then needs another one', async () => {
    const h = await ready();
    const old = await createKey(h);
    await h.ok('DELETE', `/credentials/${old.id}?revision=0`);
    const fresh = await createKey(h);
    expect(fresh.id).not.toBe(old.id);
    const refused = await h.call('POST', `/credentials/${old.id}/restore`, { revision: 1 });
    expect([refused.statusCode, errorCode(refused)]).toEqual([409, 'name_taken']);
    const restored = await h.ok<CredentialDto>('POST', `/credentials/${old.id}/restore`, {
      revision: 1,
      new_name: 'Déploiement CI (ancien)',
    });
    expect(restored).toMatchObject({ status: 'expiring', name: 'Déploiement CI (ancien)' });
  });

  it('A23: a closed entry comes back without a key, first in the list', async () => {
    const h = await ready();
    const key = await createKey(h);
    await createKey(h, { name: 'Expirée' }, { expires_on: '2026-12-01' });
    const closed = await h.ok<CredentialDto>('POST', `/credentials/${key.id}/close`, {
      revision: 0,
      revoked_on: TODAY,
    });
    expect(closed).toMatchObject({ status: 'closed', current_version: null });
    expect(
      errorCode(await h.call('PATCH', `/credentials/${key.id}`, { revision: 1, usage_note: 'x' })),
    ).toBe('credential_closed');
    await h.ok('POST', `/credentials/${key.id}/restore`, { revision: 1 });
    const [first] = await h.items<CredentialDto>('/credentials');
    expect(first).toMatchObject({ id: key.id, status: 'needs_version', days_left: null });
    const renewed = await h.ok<CredentialDto>('POST', `/credentials/${key.id}/rotate`, {
      revision: 2,
      version: { issued_on: TODAY, expires_on: '2027-12-22' },
    });
    expect(renewed).toMatchObject({ status: 'valid', current_version: { version_no: 2 } });
  });
});

describe('audit', () => {
  it('records who changed what, before and after', async () => {
    const h = await createHarness({ mode: 'team' });
    await seed(h);
    const key = await createKey(h);
    await h.ok(
      'PATCH',
      `/credentials/${key.id}`,
      { revision: 0, usage_note: 'Serveur 2' },
      { role: 'editor' },
    );
    const [event] = await h.items<AuditDto>(`/credentials/${key.id}/audit-events`);
    expect(event).toMatchObject({
      action: 'updated',
      source: 'api',
      actor: 'editor <editor@example.org>',
      before: { usage_note: '' },
      after: { usage_note: 'Serveur 2' },
    });
  });

  it('writes nothing when a change is refused', async () => {
    const h = await ready();
    const count = () =>
      (h.rt.db.db.prepare('SELECT COUNT(*) AS n FROM audit_events').get() as { n: number }).n;
    const before = count();
    await h.call('POST', '/credentials', keyInput({ project: 'inconnu' }));
    expect(count()).toBe(before);
  });
});

describe('directory', () => {
  it('refuses to archive what active keys use, and a taken short name', async () => {
    const h = await createHarness();
    const ids = await seed(h);
    await createKey(h);
    expect(
      errorCode(await h.call('PATCH', `/teams/${ids.team}`, { revision: 0, status: 'archived' })),
    ).toBe('in_use');
    expect(errorCode(await h.call('POST', '/teams', { slug: 'plateforme', name: 'X' }))).toBe(
      'slug_taken',
    );
    expect(
      errorCode(
        await h.call('POST', '/people', {
          display_name: 'X',
          email: 'ALICE@example.org',
          team: 'plateforme',
        }),
      ),
    ).toBe('email_taken');
  });
});
