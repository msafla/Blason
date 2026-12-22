import { describe, expect, it } from 'vitest';
import {
  type AlertMessage,
  escapeSlack,
  formatAlert,
  formatDigest,
  formatGroup,
  readOutcome,
} from '../../src/server/notify/slack';

const ALERT: AlertMessage = {
  kind: 'expiry',
  severity: 'critical',
  days_left: 3,
  due_on: '2026-12-25',
  credential_id: '8a4d2c7b-3f3e-4c58-8a53-5b0e6d1f7c22',
  name: 'Déploiement CI',
  app: 'GitHub',
  environment: 'production',
  project: 'Site vitrine',
  team: 'Plateforme',
  owner: { name: 'Alice', slack: 'U0ALICE01' },
  backup: { name: 'Bruno', slack: null },
  permissions: [
    { permission: 'contents', level: 'write' },
    { permission: 'packages', level: 'read' },
  ],
};

describe('messages', () => {
  it('follows the layout of the specification', () => {
    expect(formatAlert(ALERT, null).text).toBe(
      [
        'Critique : une clé expire dans 3 jours',
        'Déploiement CI, GitHub, production',
        'Projet : Site vitrine · Équipe : Plateforme',
        'Responsable : <@U0ALICE01> · Remplaçant : Bruno',
        'Expire le 25 décembre 2026',
        'Permissions : contents (écriture), packages (lecture)',
      ].join('\n'),
    );
  });

  it('A16: typed text cannot mention anyone nor forge a link', () => {
    const name = '<!channel> & <https://evil.test|clic>';
    for (const { text, blocks } of [
      formatAlert(
        { ...ALERT, name, owner: { name: '<@U0EVIL>', slack: null } },
        'https://blason.example',
      ),
      formatGroup([{ ...ALERT, name }], null),
      formatDigest({
        date: '2026-12-21',
        teams: ['<!here>'],
        total: 1,
        attention: [{ name, app: '<!everyone>', environment: 'production', days_left: 2 }],
        revoke_pending: 0,
        unowned: 0,
      }),
    ]) {
      const all = text + JSON.stringify(blocks);
      expect(all).toContain('&lt;!channel&gt; &amp; &lt;https://evil.test|clic&gt;');
      expect(all).not.toMatch(/<!|<https:\/\/evil|<@U0EVIL/);
    }
    expect(escapeSlack('&lt;')).toBe('&amp;lt;');
  });

  it('links to the entry only when the address is public', () => {
    expect(formatAlert(ALERT, null).text).not.toContain('Ouvrir la fiche');
    expect(formatAlert(ALERT, 'https://blason.example').text).toContain(
      `<https://blason.example/credentials/${ALERT.credential_id}|Ouvrir la fiche>`,
    );
  });

  it('keeps every block within the limits of Slack', () => {
    const many = Array.from({ length: 2000 }, (_, index) => ({
      ...ALERT,
      name: `${'n'.repeat(110)}${index}`,
    }));
    const { blocks } = formatGroup(many, 'https://blason.example');
    expect(blocks.length).toBeLessThanOrEqual(50);
    for (const block of blocks as { text: { text: string } }[]) {
      expect(block.text.text.length).toBeLessThanOrEqual(3000);
    }
    expect(JSON.stringify(blocks)).toContain('autres dans BLASON');
    const wide = formatAlert(
      {
        ...ALERT,
        permissions: Array.from({ length: 100 }, (_, i) => ({
          permission: `&${'p'.repeat(118)}${i}`,
          level: 'read',
        })),
      },
      null,
    );
    expect((wide.blocks[0] as { text: { text: string } }).text.text.length).toBeLessThan(3000);
  });
});

describe('answers of Slack', () => {
  const outcome = (status: number, json: unknown, retryAfter: number | null = null) =>
    readOutcome({ status, json, retryAfter });

  it('A8: only 200 with ok: true counts as sent', () => {
    expect(outcome(200, { ok: true }).kind).toBe('sent');
    expect(outcome(200, { ok: false, error: 'channel_not_found' })).toEqual({
      kind: 'dead',
      code: 'channel_not_found',
      scope: 'target',
    });
    expect(outcome(200, { ok: false, error: 'invalid_auth' })).toMatchObject({
      scope: 'connector',
    });
    expect(outcome(200, null)).toMatchObject({ kind: 'retry' });
    expect(outcome(200, { ok: false, error: 'internal_error' })).toMatchObject({ kind: 'retry' });
    expect(outcome(503, null)).toMatchObject({ kind: 'retry', code: 'http_503' });
    expect(outcome(429, null, 40)).toMatchObject({ kind: 'wait', seconds: 40 });
    expect(outcome(404, null)).toMatchObject({ kind: 'dead', code: 'http_404' });
  });

  it('never copies free text from an answer', () => {
    expect(outcome(200, { ok: false, error: 'Bearer abc! <x>' })).toMatchObject({
      code: 'http_200',
    });
  });
});
