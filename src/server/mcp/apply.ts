import type { z } from 'zod';
import type { CredentialPatch, VersionPatch } from '../../shared/schemas';
import { currentActor } from '../context';
import {
  closeCredential,
  createCredential,
  deleteCredential,
  getCredential,
  restoreCredential,
  revokeVersion,
  rotateCredential,
  setPermissions,
  updateCredential,
  updateVersion,
} from '../domain/credentials';
import { createEntry, type DirectoryKind, getEntry, updateEntry } from '../domain/directory';
import {
  createPolicy,
  getAlertSettings,
  getPolicy,
  updateAlertSettings,
  updatePolicy,
} from '../domain/policies';
import { acknowledgeAlert, getAlert } from '../engine/alerts';
import { AppError } from '../http/errors';
import type { Runtime } from '../runtime';
import type { WRITE_OPERATIONS, WriteName } from './operations';

type Input<N extends WriteName> = z.output<(typeof WRITE_OPERATIONS)[N]['input']>;
type Snapshot = Record<string, unknown>;

/** How one operation finds its target, reads it, and changes it with the domain functions. */
type Applier<N extends WriteName> = {
  target?: (rt: Runtime, input: Input<N>) => string;
  read?: (rt: Runtime, id: string) => Snapshot;
  run: (rt: Runtime, input: Input<N>, id: string, revision: number | undefined) => Snapshot;
};

const rest = <T extends object>(input: T): Omit<T, 'id' | 'revision' | 'version_no'> => {
  const copy = { ...input } as Record<string, unknown>;
  delete copy.id;
  delete copy.revision;
  delete copy.version_no;
  return copy as Omit<T, 'id' | 'revision' | 'version_no'>;
};

const LOOKUP = {
  teams: 'slug = @ref',
  projects: 'slug = @ref',
  apps: 'slug = @ref',
  people: 'email = lower(@ref)',
  alert_policies: 'name = @ref',
};

function find(rt: Runtime, table: keyof typeof LOOKUP, ref: string): string {
  const row = rt.db.db
    .prepare(`SELECT id FROM ${table} WHERE id = @ref OR ${LOOKUP[table]}`)
    .get({ ref }) as { id: string } | undefined;
  if (!row) {
    throw new AppError(422, 'unknown_reference', 'Nothing has this identifier or short name', {
      id: ['unknown_reference'],
    });
  }
  return row.id;
}

const create = <N extends WriteName>(kind: DirectoryKind): Applier<N> => ({
  run: (rt, input) => createEntry(rt, kind, input as never) as Snapshot,
});
const update = <N extends WriteName>(kind: DirectoryKind): Applier<N> => ({
  target: (rt, input) => find(rt, kind, (input as { id: string }).id),
  read: (rt, id) => getEntry(rt, kind, id) as Snapshot,
  run: (rt, input, id, revision) =>
    updateEntry(rt, kind, id, rest(input as object) as never, revision) as Snapshot,
});

/** An operation on an existing key. */
const onKey = <N extends WriteName>(run: Applier<N>['run']): Applier<N> => ({
  target: (_rt, input) => (input as { id: string }).id,
  read: getCredential,
  run,
});

const APPLIERS: { [N in WriteName]: Applier<N> } = {
  create_team: create('teams'),
  update_team: update('teams'),
  create_person: create('people'),
  update_person: update('people'),
  create_project: create('projects'),
  update_project: update('projects'),
  create_app: create('apps'),
  update_app: update('apps'),
  create_credential: { run: createCredential },
  update_credential: onKey((rt, input, id, revision) =>
    updateCredential(rt, id, rest(input) as CredentialPatch, revision),
  ),
  set_permissions: onKey((rt, input, id, revision) =>
    setPermissions(rt, id, input.permissions, revision),
  ),
  update_version: onKey((rt, input, id, revision) =>
    updateVersion(rt, id, input.version_no, rest(input) as VersionPatch, revision),
  ),
  close_credential: onKey((rt, input, id, revision) =>
    closeCredential(rt, id, input.revoked_on, revision),
  ),
  delete_credential: onKey((rt, _input, id, revision) => deleteCredential(rt, id, revision)),
  restore_credential: onKey((rt, input, id, revision) =>
    restoreCredential(rt, id, input.new_name, revision),
  ),
  rotate_credential: onKey((rt, input, id, revision) =>
    rotateCredential(rt, id, rest(input) as never, revision),
  ),
  revoke_version: onKey((rt, input, id, revision) => {
    const { version_no, revoked_on } = input as { version_no: number; revoked_on: string };
    return revokeVersion(rt, id, version_no, revoked_on, revision);
  }),
  acknowledge_alert: {
    target: (_rt, input) => (input as { id: string }).id,
    read: getAlert,
    run: (rt, _input, id) => acknowledgeAlert(rt, id, currentActor('mcp')),
  },
  create_alert_policy: { run: createPolicy },
  update_alert_policy: {
    target: (rt, input) => find(rt, 'alert_policies', (input as { id: string }).id),
    read: getPolicy,
    run: (rt, input, id, revision) => updatePolicy(rt, id, rest(input) as never, revision),
  },
  update_alert_settings: {
    target: () => '1',
    read: getAlertSettings,
    run: (rt, input, _id, revision) => updateAlertSettings(rt, rest(input) as never, revision),
  },
};

export type Executed = {
  target_id: string | null;
  /** Revision of the target before the change; null for a creation. */
  base_revision: number | null;
  before: Snapshot | null;
  after: Snapshot;
};

/** Runs one operation inside the caller's transaction. */
export function execute(
  rt: Runtime,
  name: WriteName,
  input: unknown,
  revision?: number | undefined,
): Executed {
  const applier = APPLIERS[name] as Applier<WriteName>;
  const typed = input as Input<WriteName>;
  const id = applier.target?.(rt, typed) ?? null;
  const before = id && applier.read ? applier.read(rt, id) : null;
  const after = applier.run(rt, typed, id ?? '', revision);
  return {
    target_id: id,
    base_revision: typeof before?.revision === 'number' ? before.revision : null,
    before,
    after,
  };
}
