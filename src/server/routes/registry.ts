import type { FastifyInstance } from 'fastify';
import { idempotent } from '../api/idempotency';
import { route } from '../api/register';
import { listAuditEvents } from '../db/audit';
import * as credentials from '../domain/credentials';
import {
  createEntry,
  DIRECTORY_KINDS,
  getEntry,
  listEntries,
  updateEntry,
} from '../domain/directory';
import { buildSummary, searchRegistry } from '../domain/summary';
import { buildCalendar, buildCsv } from '../exports/exports';
import type { Runtime } from '../runtime';

export function registerRegistryRoutes(app: FastifyInstance, rt: Runtime): void {
  // --- Credentials ---------------------------------------------------------------
  route(app, rt, 'credentials.list', ({ query: { page, page_size, sort, ...filter } }) =>
    credentials.listCredentials(rt, filter, { page, page_size, sort }),
  );
  route(app, rt, 'credentials.create', ({ request, body }) =>
    idempotent(rt, request, () => credentials.createCredential(rt, body)),
  );
  route(app, rt, 'credentials.get', ({ params }) => credentials.getCredential(rt, params.id));
  route(app, rt, 'credentials.patch', ({ params, body: { revision, ...patch } }) =>
    credentials.updateCredential(rt, params.id, patch, revision),
  );
  route(app, rt, 'credentials.permissions', ({ params, body }) =>
    credentials.setPermissions(rt, params.id, body.permissions, body.revision),
  );
  route(app, rt, 'credentials.version.patch', ({ params, body: { revision, ...patch } }) =>
    credentials.updateVersion(rt, params.id, params.no, patch, revision),
  );
  route(app, rt, 'credentials.rotate', ({ request, params, body: { revision, ...input } }) =>
    idempotent(rt, request, () => credentials.rotateCredential(rt, params.id, input, revision)),
  );
  route(app, rt, 'credentials.version.revoke', ({ params, body }) =>
    credentials.revokeVersion(rt, params.id, params.no, body.revoked_on, body.revision),
  );
  route(app, rt, 'credentials.close', ({ params, body }) =>
    credentials.closeCredential(rt, params.id, body.revoked_on, body.revision),
  );
  route(app, rt, 'credentials.versions', ({ params, query }) =>
    credentials.listVersions(rt, params.id, query.page, query.page_size),
  );
  route(app, rt, 'credentials.audit', ({ params, query }) => {
    credentials.getCredential(rt, params.id);
    return listAuditEvents(rt.db.db, params.id, query.page, query.page_size);
  });
  route(app, rt, 'credentials.delete', ({ params, query }) =>
    credentials.deleteCredential(rt, params.id, query.revision),
  );
  route(app, rt, 'credentials.restore', ({ params, body }) =>
    credentials.restoreCredential(rt, params.id, body.new_name, body.revision),
  );

  // --- Directory -----------------------------------------------------------------------
  for (const kind of DIRECTORY_KINDS) {
    route(app, rt, `${kind}.list`, ({ query }) => listEntries(rt, kind, query as never));
    route(app, rt, `${kind}.create`, ({ body }) => createEntry(rt, kind, body as never));
    route(app, rt, `${kind}.get`, ({ params }) => getEntry(rt, kind, params.id));
    route(app, rt, `${kind}.patch`, ({ params, body }) => {
      const { revision, ...patch } = body as unknown as { revision: number };
      return updateEntry(rt, kind, params.id, patch as never, revision);
    });
  }

  // --- Reading and exports ----------------------------------------------------------------
  route(app, rt, 'summary', () => buildSummary(rt));
  route(app, rt, 'search', ({ query }) => searchRegistry(rt, query.q));
  route(app, rt, 'exports.csv', ({ query, reply }) => {
    reply.type('text/csv; charset=utf-8');
    reply.header('Content-Disposition', 'attachment; filename="blason-cles.csv"');
    return buildCsv(rt, query);
  });
  route(app, rt, 'exports.ics', ({ query, reply }) => {
    reply.type('text/calendar; charset=utf-8');
    reply.header('Content-Disposition', 'attachment; filename="blason-echeances.ics"');
    return buildCalendar(rt, query);
  });
}
