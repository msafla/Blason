import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { MAX_BATCH_ITEMS, MAX_PENDING_PROPOSALS, PROPOSAL_TTL_MS } from '../../shared/limits';
import { type Page, type ProposalDto, requiredText } from '../../shared/schemas';
import { runWithPrivateContext } from '../context';
import { withRegistryMutation } from '../db/database';
import { AppError, parseGuarded } from '../http/errors';
import type { Runtime } from '../runtime';
import { type Executed, execute } from './apply';
import { BATCH, isEnabled, isWrite, WRITE_OPERATIONS, type WriteName } from './operations';
import { effectivePolicy } from './policy-store';

type State = ProposalDto['state'];
type ProposalRow = {
  id: string;
  tool: string;
  summary: string;
  state: State;
  expires_at: string;
  created_at: string;
};
type ItemRow = {
  proposal_id: string;
  item_no: number;
  operation: WriteName;
  payload_json: string;
  diff_json: string;
  target_id: string | null;
  base_revision: number | null;
  state: 'pending' | 'applied' | 'rejected' | 'stale';
  result_json: string | null;
};
type Diff = { before: unknown; after: unknown; depends_on: number[] };
type Line = { operation: WriteName; input: Record<string, unknown> };

export const BatchSchema = z
  .object({
    summary: requiredText(300),
    items: z
      .array(z.object({ operation: z.string().max(64), input: z.unknown() }).strict())
      .min(1)
      .max(MAX_BATCH_ITEMS),
  })
  .strict();

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

function itemsOf(db: Database.Database, id: string): ItemRow[] {
  return db
    .prepare('SELECT * FROM mcp_proposal_items WHERE proposal_id = ? ORDER BY item_no')
    .all(id) as ItemRow[];
}

function toDto(rt: Runtime, row: ProposalRow): ProposalDto {
  return {
    id: row.id,
    tool: row.tool,
    summary: row.summary,
    // Read before the daily clean-up: an old proposal is already expired.
    state: row.state === 'pending' && row.expires_at <= rt.clock.nowUtc() ? 'expired' : row.state,
    expires_at: row.expires_at,
    created_at: row.created_at,
    items: itemsOf(rt.db.db, row.id).map((item) => {
      const diff = JSON.parse(item.diff_json) as Diff;
      return {
        item_no: item.item_no,
        operation: item.operation,
        state: item.state,
        target_id: item.target_id,
        depends_on: diff.depends_on,
        before: diff.before,
        after: diff.after,
        result: item.result_json ? (JSON.parse(item.result_json) as unknown) : null,
      };
    }),
  };
}

function rowOf(rt: Runtime, id: string): ProposalRow {
  const row = rt.db.db.prepare('SELECT * FROM mcp_proposals WHERE id = ?').get(id) as
    | ProposalRow
    | undefined;
  if (!row) throw new AppError(404, 'not_found', 'No such proposal');
  return row;
}

export const getProposal = (rt: Runtime, id: string): ProposalDto => toDto(rt, rowOf(rt, id));

export function listProposals(
  rt: Runtime,
  query: { page: number; page_size: number; state?: State | undefined },
): Page<ProposalDto> {
  const { db } = rt.db;
  const now = rt.clock.nowUtc();
  const where = `WHERE @state IS NULL
    OR (CASE WHEN state = 'pending' AND expires_at <= @now THEN 'expired' ELSE state END) = @state`;
  const params = { state: query.state ?? null, now };
  const total = (
    db.prepare(`SELECT COUNT(*) AS n FROM mcp_proposals ${where}`).get(params) as { n: number }
  ).n;
  const rows = db
    .prepare(
      `SELECT * FROM mcp_proposals ${where} ORDER BY created_at DESC, rowid DESC LIMIT @limit OFFSET @offset`,
    )
    .all({
      ...params,
      limit: query.page_size,
      offset: (query.page - 1) * query.page_size,
    }) as ProposalRow[];
  return {
    items: rows.map((row) => toDto(rt, row)),
    page: query.page,
    page_size: query.page_size,
    total,
  };
}

export function countPending(rt: Runtime): number {
  return (
    rt.db.db
      .prepare("SELECT COUNT(*) AS n FROM mcp_proposals WHERE state = 'pending' AND expires_at > ?")
      .get(rt.clock.nowUtc()) as { n: number }
  ).n;
}

export function expireProposals(db: Database.Database, nowUtc: string): void {
  db.prepare(
    "UPDATE mcp_proposals SET state = 'expired', updated_at = @now WHERE state = 'pending' AND expires_at <= @now",
  ).run({ now: nowUtc });
}

// ---------------------------------------------------------------------------
// Proposing
// ---------------------------------------------------------------------------

/** Fields that only add noise to a before/after table. */
const NOISE = new Set(['id', 'revision', 'created_at', 'updated_at', 'next_actions']);

/** For a change, only what moved; for a creation, the whole object. */
function diffOf({ before, after }: Executed): { before: unknown; after: unknown } {
  const keys = Object.keys(after).filter(
    (key) =>
      !NOISE.has(key) && (!before || JSON.stringify(before[key]) !== JSON.stringify(after[key])),
  );
  const pick = (from: Record<string, unknown>) =>
    Object.fromEntries(keys.map((key) => [key, from[key]]));
  // The name always shows which object a line is about.
  const label = Object.fromEntries(
    ['name', 'label', 'display_name', 'credential']
      .filter((key) => before && key in before)
      .map((key) => [key, before?.[key]]),
  );
  return { before: before ? { ...label, ...pick(before) } : null, after: pick(after) };
}

/** Short names that a line makes available to the following ones. */
function provides(line: Line): string[] {
  const { slug, email, name } = line.input;
  const kind = line.operation.replace(/^(create|update)_/, '');
  if (kind === 'person') return email ? [`person:${String(email).toLowerCase()}`] : [];
  if (kind === 'alert_policy') return name ? [`alert_policy:${name}`] : [];
  return ['team', 'project', 'app'].includes(kind) && slug ? [`${kind}:${slug}`] : [];
}

function uses(line: Line): string[] {
  const names: string[] = [];
  const add = (kind: string, value: unknown) => {
    if (typeof value === 'string') {
      names.push(`${kind}:${kind === 'person' ? value.toLowerCase() : value}`);
    }
  };
  const { input, operation } = line;
  add('team', input.team);
  add('project', input.project);
  add('app', input.app);
  add('person', input.owner);
  add('person', input.backup_owner);
  add('alert_policy', input.alert_policy);
  add(operation.replace(/^update_/, ''), input.id);
  return names;
}

/** Earlier lines that must be applied for this one to make sense. */
function dependencies(lines: Line[], targets: (string | null)[], index: number): number[] {
  const line = lines[index] as Line;
  const wanted = new Set(uses(line));
  const target = targets[index];
  return lines
    .slice(0, index)
    .flatMap((earlier, position) =>
      provides(earlier).some((name) => wanted.has(name)) ||
      (target !== null && targets[position] === target)
        ? [position + 1]
        : [],
    );
}

class Rollback extends Error {}

/** Runs `fn` for real, then undoes everything: the diff is what the change really does. */
function dryRun<T>(rt: Runtime, fn: () => T): T {
  let result: { value: T } | null = null;
  try {
    withRegistryMutation(rt, () => {
      result = { value: fn() };
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
  return (result as unknown as { value: T }).value;
}

function prefixed(error: unknown, no: number, single: boolean): unknown {
  if (single || !(error instanceof AppError)) return error;
  const fields = Object.fromEntries(
    Object.entries(error.fields).map(([key, value]) => [`items.${no}.${key}`, value]),
  );
  return new AppError(error.statusCode, error.code, `Line ${no}: ${error.message}`, {
    [`items.${no}`]: [error.code],
    ...fields,
  });
}

/** A single write is a proposal of one line. */
export function propose(rt: Runtime, name: string, args: unknown): ProposalDto {
  const single = name !== BATCH;
  const policy = effectivePolicy(rt);
  let summary = '';
  let raw: { operation: string; input: unknown }[];
  if (single) {
    raw = [{ operation: name, input: args }];
  } else {
    // Each line is guarded below with its own acknowledgement; the envelope here.
    const envelope = (args ?? {}) as { items?: unknown };
    const { items, ...head } = envelope;
    parseGuarded(BatchSchema.pick({ summary: true }).loose(), head);
    const count = Array.isArray(items) ? items.length : 0;
    if (count > MAX_BATCH_ITEMS) {
      throw new AppError(
        422,
        'batch_too_large',
        `A batch holds ${MAX_BATCH_ITEMS} lines at most: send several batches`,
        { items: ['batch_too_large'] },
      );
    }
    const batch = BatchSchema.safeParse({ ...head, items });
    if (!batch.success) {
      throw new AppError(
        422,
        'validation_error',
        'Expected { summary, items: [{ operation, input }] }',
        {
          items: ['invalid_batch'],
        },
      );
    }
    summary = batch.data.summary;
    raw = batch.data.items as { operation: string; input: unknown }[];
  }

  const lines = raw.map((item, index): Line => {
    try {
      if (!isWrite(item.operation)) {
        throw new AppError(422, 'unknown_operation', 'Not a write operation: see search_api', {
          operation: ['unknown_operation'],
        });
      }
      if (!isEnabled(policy, item.operation)) {
        throw new AppError(
          403,
          'mcp_operation_disabled',
          'This permission is off: a person can enable it in Paramètres',
        );
      }
      const input = parseGuarded(
        WRITE_OPERATIONS[item.operation].input as z.ZodType,
        item.input ?? {},
      );
      return { operation: item.operation, input: input as Record<string, unknown> };
    } catch (error) {
      throw prefixed(error, index + 1, single);
    }
  });

  const now = rt.clock.nowUtc();
  const argumentsHash = createHash('sha256')
    .update(JSON.stringify([summary, lines]))
    .digest('hex');
  const known = rt.db.db
    .prepare(
      "SELECT * FROM mcp_proposals WHERE state = 'pending' AND arguments_hash = ? AND expires_at > ?",
    )
    .get(argumentsHash, now) as ProposalRow | undefined;
  if (known) return toDto(rt, known);
  if (countPending(rt) >= MAX_PENDING_PROPOSALS) {
    throw new AppError(
      429,
      'proposal_quota_exceeded',
      `${MAX_PENDING_PROPOSALS} proposals already wait for a person: group the changes with propose_batch`,
    );
  }

  const executed = dryRun(rt, () =>
    lines.map((line, index) => {
      try {
        return execute(rt, line.operation, line.input, line.input.revision as number | undefined);
      } catch (error) {
        throw prefixed(error, index + 1, single);
      }
    }),
  );
  const targets = executed.map((item) => item.target_id);
  const id = randomUUID();
  return withRegistryMutation(rt, (tx) => {
    tx.db
      .prepare(
        `INSERT INTO mcp_proposals
           (id, tool, summary, arguments_hash, state, expires_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`,
      )
      .run(
        id,
        name,
        summary || (WRITE_OPERATIONS[lines[0]?.operation as WriteName].description as string),
        argumentsHash,
        new Date(Date.parse(now) + PROPOSAL_TTL_MS).toISOString(),
        now,
        now,
      );
    const insert = tx.db.prepare(
      `INSERT INTO mcp_proposal_items
         (proposal_id, item_no, operation, payload_json, diff_json, target_id, base_revision, state)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`,
    );
    executed.forEach((item, index) => {
      const line = lines[index] as Line;
      const depends_on = dependencies(lines, targets, index);
      const earlier = executed.slice(0, index);
      // Created by an earlier line: this identifier was undone with the dry run.
      const created = earlier.some(
        (other) => other.target_id === null && other.after.id === item.target_id,
      );
      const moved = earlier.some((other) => other.target_id === item.target_id);
      insert.run(
        id,
        index + 1,
        line.operation,
        JSON.stringify(line.input),
        JSON.stringify({ ...diffOf(item), depends_on } satisfies Diff),
        created ? null : item.target_id,
        created || moved ? null : item.base_revision,
      );
    });
    return getProposal(rt, id);
  });
}

// ---------------------------------------------------------------------------
// Deciding
// ---------------------------------------------------------------------------

function setItem(
  db: Database.Database,
  item: ItemRow,
  state: ItemRow['state'],
  result?: unknown,
): void {
  item.state = state;
  db.prepare(
    'UPDATE mcp_proposal_items SET state = ?, result_json = ? WHERE proposal_id = ? AND item_no = ?',
  ).run(
    state,
    result === undefined ? item.result_json : JSON.stringify(result),
    item.proposal_id,
    item.item_no,
  );
}

function pendingRow(rt: Runtime, id: string): ProposalRow {
  const row = rowOf(rt, id);
  if (row.state === 'pending' && row.expires_at <= rt.clock.nowUtc()) {
    expireProposals(rt.db.db, rt.clock.nowUtc());
    throw new AppError(409, 'proposal_expired', 'This proposal expired: ask for a new one');
  }
  if (row.state !== 'pending') {
    throw new AppError(409, 'proposal_settled', `This proposal is already ${row.state}`);
  }
  return row;
}

export function rejectProposal(rt: Runtime, id: string): ProposalDto {
  return withRegistryMutation(rt, (tx) => {
    pendingRow(rt, id);
    for (const item of itemsOf(tx.db, id)) setItem(tx.db, item, 'rejected');
    tx.db
      .prepare("UPDATE mcp_proposals SET state = 'rejected', updated_at = ? WHERE id = ?")
      .run(tx.nowUtc, id);
    tx.audit({ entity_type: 'mcp_proposal', entity_id: id, action: 'rejected' });
    return getProposal(rt, id);
  });
}

const dependsOn = (item: ItemRow): number[] => (JSON.parse(item.diff_json) as Diff).depends_on;

/** Lines left once those that depend on a dropped line are dropped too. */
function dropDependents(kept: ItemRow[], dropped: Set<number>): ItemRow[] {
  return kept.filter((item) => {
    if (dropped.has(item.item_no)) return false;
    if (!dependsOn(item).some((no) => dropped.has(no))) return true;
    dropped.add(item.item_no);
    return false;
  });
}

const run = (rt: Runtime, item: ItemRow): Executed =>
  execute(rt, item.operation, JSON.parse(item.payload_json), item.base_revision ?? undefined);

/**
 * Applies the chosen lines in one synchronous transaction. A line that no
 * longer applies (its object moved, its name was taken) leaves the batch first,
 * with those that depend on it; what remains is applied entirely or not at all.
 */
export function approveProposal(
  rt: Runtime,
  id: string,
  chosen: number[] | undefined,
  hooks: { afterItem?: (no: number) => void } = {},
): ProposalDto {
  pendingRow(rt, id);
  const items = itemsOf(rt.db.db, id);
  const rejected = new Set(
    items.filter((item) => chosen && !chosen.includes(item.item_no)).map((item) => item.item_no),
  );
  if (chosen?.some((no) => !items.some((item) => item.item_no === no))) {
    throw new AppError(422, 'validation_error', 'Unknown line number', { items: ['unknown_line'] });
  }
  let kept = dropDependents(items, rejected);
  const stale = new Map<number, string>();

  return runWithPrivateContext({ source: 'mcp' }, () => {
    for (let failed: { no: number; code: string } | null = null; ; failed = null) {
      dryRun(rt, () => {
        for (const item of kept) {
          try {
            run(rt, item);
          } catch (error) {
            if (!(error instanceof AppError)) throw error;
            failed = { no: item.item_no, code: error.code };
            return;
          }
        }
      });
      const found = failed as { no: number; code: string } | null;
      if (!found) break;
      const dropped = new Set([found.no]);
      stale.set(found.no, found.code);
      kept = dropDependents(kept, dropped);
      for (const no of dropped) if (!stale.has(no)) stale.set(no, 'depends_on_stale_line');
    }

    return withRegistryMutation(rt, (tx) => {
      for (const item of items) {
        const reason = stale.get(item.item_no);
        if (reason) setItem(tx.db, item, 'stale', { error: reason });
        else if (rejected.has(item.item_no)) setItem(tx.db, item, 'rejected');
      }
      for (const item of kept) {
        const { after } = run(rt, item);
        hooks.afterItem?.(item.item_no);
        setItem(tx.db, item, 'applied', { id: after.id ?? null, revision: after.revision ?? null });
      }
      tx.db
        .prepare('UPDATE mcp_proposals SET state = ?, updated_at = ? WHERE id = ?')
        .run(kept.length > 0 ? 'applied' : 'rejected', tx.nowUtc, id);
      tx.audit({
        entity_type: 'mcp_proposal',
        entity_id: id,
        action: kept.length > 0 ? 'approved' : 'nothing_applied',
        after: {
          applied: kept.map((item) => item.item_no),
          rejected: [...rejected],
          stale: [...stale.keys()],
        },
      });
      return getProposal(rt, id);
    });
  });
}
