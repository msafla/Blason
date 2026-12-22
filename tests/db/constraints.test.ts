import type Database from 'better-sqlite3';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/server/db/database';
import { CURRENT_SCHEMA_VERSION, migrate } from '../../src/server/db/migrate';

const T = '2026-01-01T00:00:00.000Z';
let db: Database.Database;

type Row = Record<string, string | number | null>;
function insert(table: string, row: Row): void {
  const names = Object.keys(row);
  db.prepare(
    `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map((name) => `@${name}`).join(', ')})`,
  ).run(row);
}

const stamps = { created_at: T, updated_at: T };
const ROWS: Record<string, Row> = {
  teams: { id: 't1', slug: 'a', name: 'A', ...stamps },
  people: { id: 'p1', display_name: 'P', email: 'p@x.org', team_id: 't1', ...stamps },
  projects: { id: 'j1', slug: 'j', name: 'J', team_id: 't1', ...stamps },
  apps: { id: 'a1', slug: 'g', label: 'G', ...stamps },
  alert_policies: { id: 'o1', name: 'O', thresholds_json: '[]', is_default: 1, ...stamps },
  credentials: {
    id: 'c1',
    name: 'K',
    project_id: 'j1',
    app_id: 'a1',
    team_id: 't1',
    kind: 'api_key',
    environment: 'production',
    ...stamps,
  },
  credential_versions: {
    id: 'v1',
    credential_id: 'c1',
    version_no: 1,
    issued_on: '2026-01-01',
    expires_on: '2026-06-01',
    due_set_on: '2026-01-01',
    alert_episode: 'e1',
    state: 'current',
    ...stamps,
  },
  credential_permissions: { credential_id: 'c1', permission: 'read', level: 'read' },
  alerts: {
    id: 'l1',
    version_id: 'v1',
    kind: 'expiry',
    threshold: 7,
    episode: 'e1',
    due_on: '2026-06-01',
    severity: 'critical',
    state: 'open',
    ...stamps,
  },
  connectors: { id: 'n1', name: 'N', kind: 'slack', secret_env: 'BLASON_SECRET_A', ...stamps },
  deliveries: {
    id: 'd1',
    dedupe_key: 'k1',
    kind: 'alert',
    alert_id: 'l1',
    connector_id: 'n1',
    target: 'C1',
    state: 'pending',
    next_attempt_at: T,
    created_at: T,
  },
  events: { id: 'x1', type: 'credential.created', data_json: '{}', created_at: T },
  idempotency_keys: { key: 'i1', request_hash: 'h', response_json: '{}', expires_at: T },
  instance_state: { id: 1, feed_id: 'f' },
  alert_settings: { id: 1, alert_time: '09:00', timezone: 'Europe/Paris', updated_at: T },
  mcp_proposals: {
    id: 'm1',
    tool: 'x',
    summary: 's',
    arguments_hash: 'h',
    state: 'pending',
    expires_at: T,
    ...stamps,
  },
  mcp_proposal_items: {
    proposal_id: 'm1',
    item_no: 1,
    operation: 'x',
    payload_json: '{}',
    diff_json: '{}',
    state: 'pending',
  },
  audit_events: {
    id: 'u1',
    entity_type: 'credential',
    entity_id: 'c1',
    credential_id: 'c1',
    action: 'created',
    source: 'api',
    actor: 'local',
    at_utc: T,
  },
  import_runs: {
    id: 'r1',
    filename: 'f.csv',
    sheets_json: '[]',
    status: 'uploaded',
    expires_at: T,
    ...stamps,
  },
  restore_previews: {
    id: 'w1',
    backup_id: 'b',
    base_fingerprint: '1',
    source_hash_sha256: 'h',
    engine_epoch: 'e',
    expires_at: T,
    created_at: T,
  },
};

beforeEach(() => {
  db?.close();
  db = openDatabase(':memory:').db;
  for (const [table, row] of Object.entries(ROWS)) insert(table, row);
});
afterAll(() => db.close());

/** A second row for the same table: what differs from the first, accepted then refused. */
type Case = [rule: string, table: string, accepted: Row, refused: Row];

const other = (id: string): Row => ({ id });
const v2 = { id: 'v2', version_no: 2, state: 'revoked', revoked_on: '2026-02-01' };
const CASES: Case[] = [
  ['team slug is unique', 'teams', { id: 't2', slug: 'b' }, other('t2')],
  [
    'team status',
    'teams',
    { id: 't2', slug: 'b', status: 'archived' },
    { id: 't2', slug: 'b', status: 'x' },
  ],
  ['person e-mail is unique', 'people', { id: 'p2', email: null }, other('p2')],
  [
    'person team exists',
    'people',
    { id: 'p2', email: null },
    { id: 'p2', email: null, team_id: 'no' },
  ],
  [
    'person status',
    'people',
    { id: 'p2', email: null, status: 'left' },
    { id: 'p2', email: null, status: 'x' },
  ],
  ['project slug is unique', 'projects', { id: 'j2', slug: 'k' }, other('j2')],
  [
    'project team exists',
    'projects',
    { id: 'j2', slug: 'k' },
    { id: 'j2', slug: 'k', team_id: 'no' },
  ],
  [
    'project status',
    'projects',
    { id: 'j2', slug: 'k', status: 'archived' },
    { id: 'j2', slug: 'k', status: 'x' },
  ],
  ['app slug is unique', 'apps', { id: 'a2', slug: 'h' }, other('a2')],
  [
    'app lifetime',
    'apps',
    { id: 'a2', slug: 'h', default_lifetime_days: 3650 },
    { id: 'a2', slug: 'h', default_lifetime_days: 0 },
  ],
  [
    'policy name is unique',
    'alert_policies',
    { id: 'o2', name: 'P', is_default: 0 },
    { id: 'o2', is_default: 0 },
  ],
  [
    'policy thresholds are JSON',
    'alert_policies',
    { id: 'o2', name: 'P', is_default: 0 },
    { id: 'o2', name: 'P', is_default: 0, thresholds_json: '{' },
  ],
  [
    'policy repeat',
    'alert_policies',
    { id: 'o2', name: 'P', is_default: 0, repeat_expired_days: 30 },
    { id: 'o2', name: 'P', is_default: 0, repeat_expired_days: 31 },
  ],
  [
    'one default policy',
    'alert_policies',
    { id: 'o2', name: 'P', is_default: 0 },
    { id: 'o2', name: 'P', is_default: 1 },
  ],
  [
    'policy default flag',
    'alert_policies',
    { id: 'o2', name: 'P', is_default: 0 },
    { id: 'o2', name: 'P', is_default: 2 },
  ],
  ['live name is unique', 'credentials', { id: 'c2', status: 'deleted' }, other('c2')],
  [
    'a closed entry keeps its name',
    'credentials',
    { id: 'c2', name: 'L', status: 'closed' },
    { id: 'c2', status: 'closed' },
  ],
  [
    'credential kind',
    'credentials',
    { id: 'c2', name: 'L', kind: 'other' },
    { id: 'c2', name: 'L', kind: 'x' },
  ],
  [
    'credential environment',
    'credentials',
    { id: 'c2', name: 'L', environment: 'shared' },
    { id: 'c2', name: 'L', environment: 'x' },
  ],
  [
    'credential status',
    'credentials',
    { id: 'c2', name: 'L' },
    { id: 'c2', name: 'L', status: 'x' },
  ],
  [
    'owner and backup differ',
    'credentials',
    { id: 'c2', name: 'L', owner_id: 'p1' },
    { id: 'c2', name: 'L', owner_id: 'p1', backup_owner_id: 'p1' },
  ],
  ...(
    ['project_id', 'app_id', 'team_id', 'owner_id', 'backup_owner_id', 'alert_policy_id'] as const
  ).map(
    (column): Case => [
      `credential ${column} exists`,
      'credentials',
      { id: 'c2', name: 'L' },
      { id: 'c2', name: 'L', [column]: 'no' },
    ],
  ),
  ['version credential exists', 'credential_versions', v2, { ...v2, credential_id: 'no' }],
  ['version number is unique', 'credential_versions', v2, { ...v2, version_no: 1 }],
  ['version number starts at 1', 'credential_versions', v2, { ...v2, version_no: 0 }],
  ['one current version', 'credential_versions', v2, { id: 'v2', version_no: 2 }],
  ['version state', 'credential_versions', v2, { ...v2, state: 'x' }],
  [
    'expiry after issue',
    'credential_versions',
    { ...v2, expires_on: '2026-01-01' },
    { ...v2, expires_on: '2025-12-31' },
  ],
  ['revocation after issue', 'credential_versions', v2, { ...v2, revoked_on: '2025-12-31' }],
  [
    'no expiry needs a review date',
    'credential_versions',
    { ...v2, expires_on: null, review_on: '2026-06-01', no_expiry_reason: 'r' },
    { ...v2, expires_on: null, no_expiry_reason: 'r' },
  ],
  [
    'no expiry needs a reason',
    'credential_versions',
    { ...v2, expires_on: null, review_on: '2026-06-01', no_expiry_reason: 'r' },
    { ...v2, expires_on: null, review_on: '2026-06-01' },
  ],
  [
    'expiry excludes a review date',
    'credential_versions',
    v2,
    { ...v2, review_on: '2026-06-01', no_expiry_reason: 'r' },
  ],
  [
    'superseded needs a deadline',
    'credential_versions',
    { ...v2, state: 'superseded', revoked_on: null, revoke_by: '2026-02-01' },
    { ...v2, state: 'superseded', revoked_on: null },
  ],
  [
    'only superseded has a deadline',
    'credential_versions',
    v2,
    { ...v2, state: 'current', revoked_on: null, revoke_by: '2026-02-01' },
  ],
  ['revoked needs its date', 'credential_versions', v2, { ...v2, revoked_on: null }],
  [
    'key hint length',
    'credential_versions',
    { ...v2, key_hint: 'abcd' },
    { ...v2, key_hint: 'abcde' },
  ],
  ['permission is unique per key', 'credential_permissions', { permission: 'write' }, {}],
  [
    'permission level',
    'credential_permissions',
    { permission: 'w', level: 'admin' },
    { permission: 'w', level: 'x' },
  ],
  [
    'permission credential exists',
    'credential_permissions',
    { permission: 'w' },
    { permission: 'w', credential_id: 'no' },
  ],
  ['an alert exists once', 'alerts', { id: 'l2', episode: 'e2' }, other('l2')],
  ['alert version exists', 'alerts', { id: 'l2', threshold: 3 }, { id: 'l2', version_id: 'no' }],
  ['alert kind', 'alerts', { id: 'l2', kind: 'revoke' }, { id: 'l2', kind: 'x' }],
  [
    'alert severity',
    'alerts',
    { id: 'l2', threshold: 3, severity: 'info' },
    { id: 'l2', threshold: 3, severity: 'x' },
  ],
  [
    'alert state',
    'alerts',
    { id: 'l2', threshold: 3, state: 'resolved' },
    { id: 'l2', threshold: 3, state: 'x' },
  ],
  ['connector name is unique', 'connectors', { id: 'n2', name: 'M' }, other('n2')],
  [
    'connector kind',
    'connectors',
    { id: 'n2', name: 'M' },
    { id: 'n2', name: 'M', kind: 'webhook' },
  ],
  [
    'connector holds a variable name',
    'connectors',
    { id: 'n2', name: 'M', secret_env: 'BLASON_SECRET_B2' },
    { id: 'n2', name: 'M', secret_env: 'xoxb-1' },
  ],
  [
    'connector variable has a suffix',
    'connectors',
    { id: 'n2', name: 'M' },
    { id: 'n2', name: 'M', secret_env: 'BLASON_SECRET_' },
  ],
  [
    'connector variable alphabet',
    'connectors',
    { id: 'n2', name: 'M' },
    { id: 'n2', name: 'M', secret_env: 'BLASON_SECRET_a-b' },
  ],
  [
    'connector team exists',
    'connectors',
    { id: 'n2', name: 'M', team_id: 't1' },
    { id: 'n2', name: 'M', team_id: 'no' },
  ],
  [
    'connector severity',
    'connectors',
    { id: 'n2', name: 'M', min_severity: 'critical' },
    { id: 'n2', name: 'M', min_severity: 'x' },
  ],
  [
    'connector flag',
    'connectors',
    { id: 'n2', name: 'M', enabled: 1 },
    { id: 'n2', name: 'M', enabled: 2 },
  ],
  ['a message is queued once', 'deliveries', { id: 'd2', dedupe_key: 'k2' }, other('d2')],
  [
    'delivery kind',
    'deliveries',
    { id: 'd2', dedupe_key: 'k2', kind: 'digest', alert_id: null },
    { id: 'd2', dedupe_key: 'k2', kind: 'x' },
  ],
  [
    'an alert message has its alert',
    'deliveries',
    { id: 'd2', dedupe_key: 'k2' },
    { id: 'd2', dedupe_key: 'k2', alert_id: null },
  ],
  [
    'delivery alert exists',
    'deliveries',
    { id: 'd2', dedupe_key: 'k2' },
    { id: 'd2', dedupe_key: 'k2', alert_id: 'no' },
  ],
  [
    'delivery connector exists',
    'deliveries',
    { id: 'd2', dedupe_key: 'k2' },
    { id: 'd2', dedupe_key: 'k2', connector_id: 'no' },
  ],
  [
    'delivery state',
    'deliveries',
    { id: 'd2', dedupe_key: 'k2', state: 'dead' },
    { id: 'd2', dedupe_key: 'k2', state: 'x' },
  ],
  ['event identifier is unique', 'events', { id: 'x2' }, {}],
  ['event data is JSON', 'events', { id: 'x2' }, { id: 'x2', data_json: '{' }],
  ['idempotency key is unique', 'idempotency_keys', { key: 'i2' }, {}],
  ['proposal state', 'mcp_proposals', { id: 'm2', state: 'expired' }, { id: 'm2', state: 'x' }],
  ['proposal line is unique', 'mcp_proposal_items', { item_no: 2 }, {}],
  [
    'proposal line state',
    'mcp_proposal_items',
    { item_no: 2, state: 'stale' },
    { item_no: 2, state: 'x' },
  ],
  [
    'proposal line payload is JSON',
    'mcp_proposal_items',
    { item_no: 2 },
    { item_no: 2, payload_json: '{' },
  ],
  [
    'proposal line diff is JSON',
    'mcp_proposal_items',
    { item_no: 2 },
    { item_no: 2, diff_json: '{' },
  ],
  [
    'proposal of a line exists',
    'mcp_proposal_items',
    { item_no: 2 },
    { item_no: 2, proposal_id: 'no' },
  ],
  ['audit source', 'audit_events', { id: 'u2', source: 'mcp' }, { id: 'u2', source: 'x' }],
  [
    'audit credential exists',
    'audit_events',
    { id: 'u2', credential_id: null },
    { id: 'u2', credential_id: 'no' },
  ],
  ['import status', 'import_runs', { id: 'r2', status: 'applied' }, { id: 'r2', status: 'x' }],
  ['import sheets are JSON', 'import_runs', { id: 'r2' }, { id: 'r2', sheets_json: '{' }],
  [
    'import acknowledgement flag',
    'import_runs',
    { id: 'r2', acknowledged: 1 },
    { id: 'r2', acknowledged: 2 },
  ],
];

describe('every SQL constraint, accepted then refused', () => {
  it.each(CASES)('%s', (_rule, table, accepted, refused) => {
    db.exec('SAVEPOINT before_case');
    expect(() => insert(table, { ...ROWS[table], ...accepted })).not.toThrow();
    db.exec('ROLLBACK TO before_case');
    expect(() => insert(table, { ...ROWS[table], ...refused })).toThrow(/constraint/i);
  });

  it('covers every table', () => {
    const tables = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as {
        name: string;
      }[]
    ).map((row) => row.name);
    expect(new Set([...Object.keys(ROWS), 'scheduler_state', 'mcp_policy'])).toEqual(
      new Set(tables),
    );
  });

  it('single rows: settings, scheduler, instance, MCP policy', () => {
    for (const time of ['00:00', '23:59']) {
      expect(() => db.prepare('UPDATE alert_settings SET alert_time = ?').run(time)).not.toThrow();
    }
    for (const time of ['24:00', '9:00', '12:60']) {
      expect(() => db.prepare('UPDATE alert_settings SET alert_time = ?').run(time)).toThrow(
        /CHECK/,
      );
    }
    expect(() => db.exec('UPDATE alert_settings SET digest_weekday = 7')).not.toThrow();
    expect(() => db.exec('UPDATE alert_settings SET digest_weekday = 8')).toThrow(/CHECK/);
    expect(() => db.exec('INSERT INTO scheduler_state (id) VALUES (2)')).toThrow(/CHECK/);
    expect(() => db.exec("INSERT INTO instance_state VALUES (2, 'x')")).toThrow(/CHECK/);
    expect(() => db.exec('UPDATE mcp_policy SET rotation_enabled = 1')).not.toThrow();
    expect(() => db.exec('UPDATE mcp_policy SET rotation_enabled = 2')).toThrow(/CHECK/);
  });
});

describe('triggers', () => {
  it('never deletes a key nor a version, never rewrites the audit log', () => {
    expect(() => db.exec("DELETE FROM credentials WHERE id = 'c1'")).toThrow(
      'credential_delete_forbidden',
    );
    expect(() => db.exec("DELETE FROM credential_versions WHERE id = 'v1'")).toThrow(
      'version_delete_forbidden',
    );
    expect(() => db.exec("DELETE FROM audit_events WHERE id = 'u1'")).toThrow('audit_append_only');
    expect(() => db.exec("UPDATE audit_events SET actor = 'x'")).toThrow('audit_append_only');
  });
});

describe('migrations', () => {
  it('upgrades a database of the first schema without losing the permissions', () => {
    db.exec('UPDATE mcp_policy SET rotation_enabled = 1');
    db.exec('ALTER TABLE mcp_policy DROP COLUMN assistant_approval');
    db.pragma('user_version = 1');
    expect(migrate(db)).toBe(CURRENT_SCHEMA_VERSION);
    expect(db.prepare('SELECT * FROM mcp_policy').get()).toMatchObject({
      rotation_enabled: 1,
      assistant_approval: 1,
    });
  });

  it('reaches the current version once, and refuses a newer database', () => {
    expect(db.pragma('user_version', { simple: true })).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrate(db)).toBe(CURRENT_SCHEMA_VERSION);
    db.pragma(`user_version = ${CURRENT_SCHEMA_VERSION + 1}`);
    expect(() => migrate(db)).toThrow();
  });
});
