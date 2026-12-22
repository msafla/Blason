import type { FastifyInstance } from 'fastify';
import { route } from '../api/register';
import { currentActor } from '../context';
import { readEvents } from '../db/events';
import * as connectors from '../domain/connectors';
import * as policies from '../domain/policies';
import { acknowledgeAlert, listAlerts } from '../engine/alerts';
import type { Outbox } from '../notify/outbox';
import type { Runtime } from '../runtime';

export function registerAlertRoutes(app: FastifyInstance, rt: Runtime, outbox: Outbox): void {
  route(app, rt, 'policies.list', ({ query }) =>
    policies.listPolicies(rt, query.page, query.page_size),
  );
  route(app, rt, 'policies.create', ({ body }) => policies.createPolicy(rt, body));
  route(app, rt, 'policies.get', ({ params }) => policies.getPolicy(rt, params.id));
  route(app, rt, 'policies.patch', ({ params, body: { revision, ...patch } }) =>
    policies.updatePolicy(rt, params.id, patch, revision),
  );
  route(app, rt, 'policies.preview', ({ params, body }) =>
    policies.simulatePolicy(rt, params.id, body),
  );
  route(app, rt, 'settings.alerts.get', () => policies.getAlertSettings(rt));
  route(app, rt, 'settings.alerts.patch', ({ body: { revision, ...patch } }) =>
    policies.updateAlertSettings(rt, patch, revision),
  );

  route(app, rt, 'alerts.list', ({ query }) => listAlerts(rt, query));
  route(app, rt, 'alerts.acknowledge', ({ params }) =>
    acknowledgeAlert(rt, params.id, currentActor('api')),
  );
  route(app, rt, 'events.list', ({ query }) => readEvents(rt.db.db, query));

  route(app, rt, 'connectors.list', ({ query }) =>
    connectors.listConnectors(rt, query.page, query.page_size),
  );
  route(app, rt, 'connectors.create', ({ body }) => connectors.createConnector(rt, body));
  route(app, rt, 'connectors.get', ({ params }) => connectors.getConnector(rt, params.id));
  route(app, rt, 'connectors.patch', ({ params, body: { revision, ...patch } }) =>
    connectors.updateConnector(rt, params.id, patch, revision),
  );
  // The gate is released during the call to Slack.
  route(app, rt, 'connectors.test', async ({ params, body }) => {
    const id = await rt.gate.runExclusive(() =>
      connectors.createTestDelivery(rt, params.id, body.target),
    );
    await outbox.sendNow(id);
    return rt.gate.runRead(() => connectors.getDelivery(rt, id));
  });
  route(app, rt, 'deliveries.list', ({ query }) => connectors.listDeliveries(rt, query));
  route(app, rt, 'deliveries.retry', ({ params }) => connectors.retryDelivery(rt, params.id));
}
