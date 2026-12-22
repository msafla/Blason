import { describe, expect, it } from 'vitest';
import { loadAuthConfig } from '../../src/server/auth/config';
import { LdapAuthenticator } from '../../src/server/auth/ldap';

// Runs only against a real directory seeded with docs/auth/openldap-seed.ldif:
//   BLASON_TEST_LDAP_URL=ldaps://ldap.test BLASON_TEST_LDAP_CA=/path/ca.crt npx vitest run tests/integration/ldap-live.test.ts
const url = process.env.BLASON_TEST_LDAP_URL;

describe.skipIf(!url)('LDAP against a live OpenLDAP', () => {
  const authenticator = () =>
    new LdapAuthenticator(
      loadAuthConfig({
        BLASON_AUTH_PROVIDERS: 'ldap',
        BLASON_LDAP_URL: url ?? '',
        BLASON_LDAP_STARTTLS: process.env.BLASON_TEST_LDAP_STARTTLS ?? '',
        BLASON_LDAP_ALLOW_PLAINTEXT: process.env.BLASON_TEST_LDAP_ALLOW_PLAINTEXT ?? '',
        BLASON_LDAP_CA_FILE: process.env.BLASON_TEST_LDAP_CA ?? '',
        BLASON_LDAP_BIND_DN: 'cn=blason,dc=example,dc=org',
        BLASON_LDAP_BIND_PASSWORD: 'bind-secret',
        BLASON_LDAP_USER_BASE_DN: 'ou=people,dc=example,dc=org',
        BLASON_LDAP_GROUP_BASE_DN: 'ou=groups,dc=example,dc=org',
        BLASON_LDAP_ADMIN_GROUPS: 'cn=blason-admins,ou=groups,dc=example,dc=org',
        BLASON_LDAP_VIEWER_GROUPS: 'cn=blason-viewers,ou=groups,dc=example,dc=org',
      }).ldap as NonNullable<ReturnType<typeof loadAuthConfig>['ldap']>,
    );

  it('maps group membership to roles', async () => {
    await expect(authenticator().authenticate('alice', 'alice-secret')).resolves.toMatchObject({
      role: 'admin',
      display_name: 'Alice Martin',
      email: 'alice@example.org',
    });
    await expect(authenticator().authenticate('vic', 'vic-secret')).resolves.toMatchObject({
      role: 'viewer',
    });
  });

  it('refuses bad passwords, empty passwords, accounts without a group and filter injection', async () => {
    const reason = (username: string, password: string) =>
      authenticator()
        .authenticate(username, password)
        .then(
          () => 'accepted',
          (error: { reason: string }) => error.reason,
        );
    expect(await reason('alice', 'wrong')).toBe('invalid_credentials');
    expect(await reason('alice', '')).toBe('invalid_credentials');
    expect(await reason('bob', 'bob-secret')).toBe('no_role');
    expect(await reason('*', 'alice-secret')).toBe('invalid_credentials');
    expect(await reason('alice)(uid=*', 'alice-secret')).toBe('invalid_credentials');
  });
});
