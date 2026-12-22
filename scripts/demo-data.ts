import { join } from 'node:path';
import { buildApp } from '../src/server/app';
import { AuthStore } from '../src/server/auth/store';
import { ManualClock } from '../src/server/clock';
import { loadConfig } from '../src/server/config';
import { openDatabase } from '../src/server/db/database';
import { bootstrapRegistry } from '../src/server/domain/bootstrap';
import { tick } from '../src/server/engine/scheduler';
import type { Transport } from '../src/server/http/egress';
import { effectivePolicy } from '../src/server/mcp/policy-store';
import { Ledger } from '../src/server/notify/ledger';
import { Outbox } from '../src/server/notify/outbox';
import { Runtime } from '../src/server/runtime';
import { OperationGate } from '../src/server/storage/operation-gate';
import { writeRuntimeFiles } from '../src/server/storage/runtime-files';

/** Everything here is fictional: people, teams, channels and links. */
export const DEMO_NOW = '2026-12-22T09:30:00.000Z';
const TODAY = '2026-12-22';
const HOST = '127.0.0.1:4327';
/** This channel does not exist for the fake Slack: it leaves one failed message to show. */
const BROKEN_CHANNEL = 'C0SUPPORT';

const day = (offset: number): string =>
  new Date(Date.parse(`${TODAY}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);

type Line = {
  name: string;
  app: string;
  project: string;
  team: string;
  owner?: string;
  backup?: string;
  environment?: string;
  kind?: string;
  /** Days between the demo date and the due date. */
  due: number;
  issued: number;
  reason?: string;
  hint?: string;
  usage?: string;
  permissions: [permission: string, level: string][];
};

const KEYS: Line[] = [
  {
    name: 'Déploiement du site',
    app: 'github',
    project: 'site-vitrine',
    team: 'plateforme',
    owner: 'alice',
    backup: 'bruno',
    kind: 'access_token',
    issued: -368,
    due: -3,
    hint: 'x7Qe',
    usage: 'Workflow de déploiement, à chaque fusion sur main',
    permissions: [
      ['contents', 'write'],
      ['packages', 'read'],
    ],
  },
  {
    name: 'Paiements en ligne',
    app: 'stripe',
    project: 'facturation',
    team: 'produit',
    owner: 'chloe',
    backup: 'alice',
    issued: -361,
    due: 4,
    hint: '9tKa',
    usage: 'Service de facturation, serveur de production',
    permissions: [
      ['charges', 'write'],
      ['customers', 'write'],
      ['payouts', 'read'],
    ],
  },
  {
    name: 'Résumé des tickets',
    app: 'anthropic',
    project: 'support-client',
    team: 'support',
    owner: 'emma',
    issued: -77,
    due: 13,
    hint: 'Lm3z',
    usage: 'Résumé automatique des tickets du matin',
    permissions: [['messages', 'write']],
  },
  {
    name: 'DNS et certificats',
    app: 'cloudflare',
    project: 'site-vitrine',
    team: 'plateforme',
    owner: 'bruno',
    backup: 'alice',
    issued: -340,
    due: 25,
    hint: 'c0Rv',
    permissions: [
      ['dns_records', 'write'],
      ['ssl', 'write'],
    ],
  },
  {
    name: 'Import des ventes',
    app: 'google-cloud',
    project: 'entrepot-donnees',
    team: 'donnees',
    owner: 'david',
    kind: 'service_account',
    issued: -300,
    due: 64,
    hint: 'gH2p',
    permissions: [['bigquery.dataEditor', 'write']],
  },
  {
    name: 'Sauvegardes chiffrées',
    app: 'aws',
    project: 'entrepot-donnees',
    team: 'donnees',
    owner: 'farid',
    backup: 'bruno',
    issued: -20,
    due: 70,
    hint: 'Ws8d',
    permissions: [
      ['s3:PutObject', 'write'],
      ['s3:ListBucket', 'read'],
    ],
  },
  {
    name: 'Publication des paquets',
    app: 'npm',
    project: 'site-vitrine',
    team: 'plateforme',
    owner: 'alice',
    kind: 'access_token',
    environment: 'staging',
    issued: -5,
    due: 85,
    hint: 'nP4j',
    permissions: [['publish', 'write']],
  },
  {
    name: 'Assistant interne',
    app: 'openai',
    project: 'support-client',
    team: 'support',
    owner: 'emma',
    backup: 'chloe',
    environment: 'development',
    issued: -60,
    due: 305,
    hint: 'q1Yt',
    permissions: [['responses', 'write']],
  },
  {
    name: 'Bot Slack de BLASON',
    app: 'slack',
    project: 'outils-internes',
    team: 'plateforme',
    owner: 'bruno',
    kind: 'access_token',
    issued: -120,
    due: 245,
    reason: 'Les jetons de bot Slack n’expirent pas',
    usage: 'Envoie les alertes de BLASON',
    permissions: [['chat:write', 'write']],
  },
];

/** Fills an empty data directory through the real API: same rules, same history as in use. */
export async function seedDemo(dataDir: string): Promise<void> {
  const env = { BLASON_AUTH_MODE: 'code', BLASON_SECRET_SLACK: 'demo' };
  const clock = new ManualClock(`${day(-365)}T09:00:00.000Z`);
  const slack: Transport = async (_url, init) => {
    const { channel } = JSON.parse(String(init.body)) as { channel?: string };
    return Response.json(
      channel === BROKEN_CHANNEL ? { ok: false, error: 'channel_not_found' } : { ok: true },
    );
  };
  const ledger = Ledger.open(dataDir);
  const rt = new Runtime(
    loadConfig(env, { dataDir, webDistDir: '/nonexistent-blason-web' }),
    clock,
    dataDir,
    new OperationGate(),
    openDatabase(join(dataDir, 'blason.sqlite')),
    ledger,
    slack,
    env,
  );
  bootstrapRegistry(rt);
  rt.mcpToken = writeRuntimeFiles(dataDir, {
    origin: rt.config.localOrigin,
    epoch: rt.engineEpoch,
    policy: effectivePolicy(rt),
  });
  const outbox = new Outbox(rt);
  const store = AuthStore.open(dataDir);
  const app = await buildApp({ runtime: rt, outbox, auth: { store, password: null, oidc: null } });
  const now = new Date();
  const user = store.upsertUser(
    {
      subject: 'local:owner',
      provider: 'local',
      display_name: 'Utilisateur local',
      email: null,
      role: 'admin',
    },
    now,
  );
  const cookie = `blason_session=${store.createSession(user.id, now, 3_600_000)}`;

  async function send<T = { id: string; revision: number }>(
    method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
    root = '/api/v1',
  ): Promise<T> {
    const response = await app.inject({
      method,
      url: `${root}${path}`,
      headers: {
        host: HOST,
        ...(root === ''
          ? { 'x-blason-mcp-token': rt.mcpToken }
          : { origin: `http://${HOST}`, 'x-blason-request': '1', cookie }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
    if (response.statusCode >= 300) throw new Error(`${method} ${path}: ${response.body}`);
    return (response.body ? response.json() : undefined) as T;
  }
  const on = (date: string) => clock.set(`${date}T09:00:00.000Z`);

  await send('PATCH', '/settings/alerts', { revision: 0, digest_weekday: 1 });
  for (const [slug, name, channel] of [
    ['plateforme', 'Plateforme', 'C0PLATEFORME'],
    ['produit', 'Produit', 'C0PRODUIT'],
    ['donnees', 'Données', 'C0DONNEES'],
    ['support', 'Support client', BROKEN_CHANNEL],
  ]) {
    await send('POST', '/teams', { slug, name, slack_channel_id: channel });
  }
  const people = new Map<string, { id: string; revision: number }>();
  for (const [slug, display_name, team] of [
    ['alice', 'Alice Martin', 'plateforme'],
    ['bruno', 'Bruno Petit', 'plateforme'],
    ['chloe', 'Chloé Durand', 'produit'],
    ['david', 'David Moreau', 'donnees'],
    ['emma', 'Emma Leroy', 'support'],
    ['farid', 'Farid Benali', 'donnees'],
  ] as const) {
    people.set(
      slug,
      await send('POST', '/people', {
        display_name,
        email: `${slug}@example.org`,
        slack_user_id: `U0${slug.toUpperCase()}01`,
        team,
      }),
    );
  }
  const person = (slug?: string) => (slug ? `${slug}@example.org` : null);
  for (const [slug, name, team, description] of [
    ['site-vitrine', 'Site vitrine', 'plateforme', 'Site public et sa chaîne de déploiement'],
    ['facturation', 'Facturation', 'produit', 'Paiements et factures'],
    ['entrepot-donnees', 'Entrepôt de données', 'donnees', 'Tableaux de bord et sauvegardes'],
    ['support-client', 'Support client', 'support', 'Tickets et réponses'],
    ['outils-internes', 'Outils internes', 'plateforme', 'Outils de l’équipe'],
  ]) {
    await send('POST', '/projects', { slug, name, team, description });
  }

  const enter = (line: Line) =>
    send('POST', '/credentials', {
      name: line.name,
      app: line.app,
      project: line.project,
      team: line.team,
      owner: person(line.owner),
      backup_owner: person(line.backup),
      kind: line.kind ?? 'api_key',
      environment: line.environment ?? 'production',
      usage_note: line.usage ?? '',
      permissions: line.permissions.map(([permission, level]) => ({ permission, level })),
      version: {
        issued_on: day(line.issued),
        ...(line.reason
          ? { review_on: day(line.due), no_expiry_reason: line.reason }
          : { expires_on: day(line.due) }),
        vault_url: 'https://coffre.example.org/#/vault?itemId=demo',
        key_hint: line.hint ?? null,
      },
    });
  const keys = new Map<string, { id: string; revision: number }>();
  for (const line of [...KEYS].sort((a, b) => a.issued - b.issued)) {
    on(line.issued < -365 ? day(-365) : day(line.issued));
    keys.set(line.name, await enter(line));
  }

  // Alerts start once the register is complete, as on a real first day.
  await send('POST', '/connectors', { name: 'Slack', enabled: true });
  for (let offset = -14; offset <= 0; offset += 1) {
    on(day(offset));
    if (offset === -9) {
      // Renewed, while the former key still works.
      const old = await enter({
        ...(KEYS[6] as Line),
        name: 'Miroir des paquets',
        issued: -95,
        due: -4,
      });
      await send('POST', `/credentials/${old.id}/rotate`, {
        revision: old.revision,
        version: { issued_on: day(-9), expires_on: day(81), key_hint: 'mR6u' },
        previous: { action: 'supersede', revoke_by: day(2) },
      });
    }
    if (offset === -6) {
      const old = await enter({ ...(KEYS[7] as Line), name: 'Essai de traduction', due: 40 });
      await send('POST', `/credentials/${old.id}/close`, {
        revision: old.revision,
        revoked_on: day(-6),
      });
      const twice = await enter({ ...(KEYS[1] as Line), name: 'Paiements (doublon)', due: 200 });
      await send('DELETE', `/credentials/${twice.id}?revision=${twice.revision}`);
    }
    if (offset === -2) {
      // Their keys no longer have an owner: the team is alerted instead.
      const david = people.get('david');
      await send('PATCH', `/people/${david?.id}`, { revision: david?.revision, status: 'left' });
    }
    await rt.gate.runExclusive(() => tick(rt));
    for (let turn = 0; turn < 100 && (await outbox.flush()); turn += 1) clock.advance(1000);
  }

  clock.set(DEMO_NOW);
  // Off by default: a real owner decides what the AI may propose.
  await send('PUT', '/mcp-policy', { directory_enabled: true, credentials_enabled: true });
  await send(
    'POST',
    '/internal/mcp/dispatch',
    {
      operation: 'propose_batch',
      input: {
        summary: 'Inventaire du projet Application mobile',
        items: [
          {
            operation: 'create_project',
            input: { slug: 'application-mobile', name: 'Application mobile', team: 'produit' },
          },
          {
            operation: 'create_credential',
            input: {
              name: 'Notifications mobiles',
              project: 'application-mobile',
              app: 'google-cloud',
              team: 'produit',
              owner: person('chloe'),
              kind: 'service_account',
              environment: 'production',
              permissions: [{ permission: 'firebase.messaging', level: 'write' }],
              version: { issued_on: day(-40), expires_on: day(325) },
            },
          },
          {
            operation: 'update_credential',
            input: { id: keys.get('Import des ventes')?.id, owner: person('farid') },
          },
        ],
      },
    },
    '',
  );
  await send('POST', '/auth/logout', {});
  await app.close();
  store.close();
  ledger.close();
  rt.db.close();
}
