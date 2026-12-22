import type { SearchDto, StatusCounts, SummaryDto } from '../../shared/schemas';
import { fold } from '../db/database';
import { countPending } from '../mcp/proposals';
import type { Runtime } from '../runtime';
import { countDead } from './connectors';
import { countByStatus, countFlags, listCredentials } from './credentials';

const empty = (): StatusCounts => ({
  total: 0,
  needs_version: 0,
  expired: 0,
  critical: 0,
  expiring: 0,
  no_expiry: 0,
  valid: 0,
});

function grouped(rt: Runtime, group: 'team' | 'project' | null) {
  const groups = new Map<string, { slug: string; name: string; counts: StatusCounts }>();
  for (const { slug, name, status, n } of countByStatus(rt, group)) {
    const entry = groups.get(slug) ?? { slug, name, counts: empty() };
    entry.counts[status as keyof StatusCounts] += n;
    entry.counts.total += n;
    groups.set(slug, entry);
  }
  return [...groups.values()];
}

export function buildSummary(rt: Runtime): SummaryDto {
  return {
    today: rt.today(),
    counts: grouped(rt, null)[0]?.counts ?? empty(),
    ...countFlags(rt),
    open_alerts: (
      rt.db.db.prepare("SELECT COUNT(*) AS n FROM alerts WHERE state = 'open'").get() as {
        n: number;
      }
    ).n,
    dead_deliveries: countDead(rt),
    pending_proposals: countPending(rt),
    by_team: grouped(rt, 'team'),
    by_project: grouped(rt, 'project'),
  };
}

const LIMIT = 20;

export function searchRegistry(rt: Runtime, q: string): SearchDto {
  const { db } = rt.db;
  const search = fold(q);
  const find = <T>(table: string, columns: string, fields: string[]) =>
    db
      .prepare(
        `SELECT ${columns} FROM ${table}
          WHERE ${fields.map((field) => `instr(fold(COALESCE(${field}, '')), @search) > 0`).join(' OR ')}
          ORDER BY ${fields[0]} LIMIT ${LIMIT}`,
      )
      .all({ search }) as T[];
  return {
    credentials: listCredentials(rt, { search: q }, { page: 1, page_size: LIMIT }).items.map(
      (item) => ({
        id: item.id,
        name: item.name,
        status: item.status,
        environment: item.environment,
        app: item.app.label,
        project: item.project.name,
        team: item.team.name,
        due_on: item.due_on,
        days_left: item.days_left,
      }),
    ),
    projects: find('projects', 'id, slug, name', ['name', 'slug', 'description']),
    teams: find('teams', 'id, slug, name', ['name', 'slug']),
    people: find('people', 'id, display_name, email', ['display_name', 'email']),
    apps: find('apps', 'id, slug, label', ['label', 'slug']),
  };
}
