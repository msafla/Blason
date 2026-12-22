import { randomUUID } from 'node:crypto';
import { AlertSettingsFields, type Threshold } from '../../shared/schemas';
import { parseInput } from '../http/errors';
import type { Runtime } from '../runtime';

const DEFAULT_THRESHOLDS: Threshold[] = [
  { days: 30, severity: 'info', notify: ['channel'] },
  { days: 14, severity: 'warning', notify: ['channel', 'owner'] },
  ...[7, 3, 1, 0].map(
    (days): Threshold => ({ days, severity: 'critical', notify: ['channel', 'owner', 'backup'] }),
  ),
];

/** Common issuers, so the first entry does not start with an empty list. */
const APPS: [slug: string, label: string, console: string][] = [
  ['anthropic', 'Anthropic', 'https://platform.claude.com/settings/keys'],
  ['aws', 'AWS', 'https://console.aws.amazon.com/iam/home#/security_credentials'],
  ['cloudflare', 'Cloudflare', 'https://dash.cloudflare.com/profile/api-tokens'],
  ['github', 'GitHub', 'https://github.com/settings/tokens'],
  ['gitlab', 'GitLab', 'https://gitlab.com/-/user_settings/personal_access_tokens'],
  ['google-cloud', 'Google Cloud', 'https://console.cloud.google.com/apis/credentials'],
  ['npm', 'npm', 'https://www.npmjs.com/settings/~/tokens'],
  ['openai', 'OpenAI', 'https://platform.openai.com/api-keys'],
  ['slack', 'Slack', 'https://api.slack.com/apps'],
  ['stripe', 'Stripe', 'https://dashboard.stripe.com/apikeys'],
];

/** First start only: default policy, settings from the environment, issuers, feed identity. */
export function bootstrapRegistry(rt: Runtime): void {
  const { db } = rt.db;
  if (db.prepare('SELECT 1 FROM instance_state WHERE id = 1').get()) return;
  const settings = parseInput(AlertSettingsFields, {
    alert_time: rt.config.alertTime,
    timezone: rt.config.timezone,
  });
  const now = rt.clock.nowUtc();
  db.transaction(() => {
    db.prepare('INSERT INTO instance_state (id, feed_id) VALUES (1, ?)').run(randomUUID());
    db.prepare(
      `INSERT INTO alert_settings (id, alert_time, timezone, digest_weekday, updated_at)
       VALUES (1, ?, ?, 1, ?)`,
    ).run(settings.alert_time, settings.timezone, now);
    db.prepare(
      `INSERT INTO alert_policies
         (id, name, thresholds_json, repeat_expired_days, is_default, created_at, updated_at)
       VALUES (?, 'Par défaut', ?, 7, 1, ?, ?)`,
    ).run(randomUUID(), JSON.stringify(DEFAULT_THRESHOLDS), now, now);
    const app = db.prepare(
      'INSERT INTO apps (id, slug, label, console_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    for (const [slug, label, console] of APPS)
      app.run(randomUUID(), slug, label, console, now, now);
  })();
}
