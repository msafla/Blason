import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CredentialCreateSchema, type DiagnosticsDto } from '../../shared/schemas';
import { backupDir, listManifests, verifySqliteFile } from '../backups/catalog';
import { localMoment } from '../clock';
import { CURRENT_SCHEMA_VERSION } from '../db/migrate';
import { addDays } from '../domain/civil-date';
import { createTestDelivery, getDelivery, listConnectors } from '../domain/connectors';
import { getAlertSettings, listPolicies } from '../domain/policies';
import { reachedThreshold } from '../engine/expiry';
import { lastTickOn } from '../engine/scheduler';
import { EgressError } from '../http/egress';
import { AppError, parseGuarded } from '../http/errors';
import { connectorToken, type Outbox } from '../notify/outbox';
import { testSlackToken } from '../notify/slack';
import type { Runtime } from '../runtime';
import { ensurePrivateDir } from '../storage/paths';

type Check = DiagnosticsDto['checks'][number];
type Verdict = Pick<Check, 'status' | 'detail'> & { action?: string };

const ok = (detail: string): Verdict => ({ status: 'ok', detail });
const failed = (detail: string, action: string): Verdict => ({ status: 'failed', detail, action });
const warning = (detail: string, action: string): Verdict => ({
  status: 'warning',
  detail,
  action,
});

function checkDatabase({ db: { db } }: Runtime): Verdict {
  const restore = 'Arrêter BLASON, copier le volume, puis restaurer la dernière sauvegarde.';
  try {
    if (db.pragma('integrity_check', { simple: true }) !== 'ok') {
      return failed('La base est abîmée.', restore);
    }
    if ((db.pragma('foreign_key_check') as unknown[]).length > 0) {
      return failed('Des liens entre les fiches sont rompus.', restore);
    }
    const version = db.pragma('user_version', { simple: true });
    return version === CURRENT_SCHEMA_VERSION
      ? ok(`Base intègre, schéma ${version}.`)
      : failed(
          `Schéma ${version}, attendu ${CURRENT_SCHEMA_VERSION}.`,
          'Installer la bonne version de BLASON.',
        );
  } catch {
    return failed('La base ne se lit plus.', restore);
  }
}

function checkDetector(rt: Runtime): Verdict {
  // Built here so that no key-shaped text lives in the source code.
  const canary = `ghp_${randomBytes(18).toString('hex')}`;
  const action = 'Ne rien saisir, puis réinstaller une version publiée de BLASON.';
  try {
    parseGuarded(CredentialCreateSchema, { name: canary });
    return failed('Une fausse clé a été acceptée.', action);
  } catch (error) {
    if (!(error instanceof AppError) || error.code !== 'secret_detected') {
      return failed('Une fausse clé n’a pas été reconnue.', action);
    }
    if (JSON.stringify(error.toBody()).includes(canary)) {
      return failed('Le message d’erreur répète la clé.', action);
    }
  }
  const files = [rt.db.path, `${rt.db.path}-wal`].filter(existsSync);
  return files.some((file) => readFileSync(file).includes(canary))
    ? failed('Une fausse clé a été écrite sur le disque.', action)
    : ok('Une fausse clé est refusée et n’est écrite nulle part.');
}

function checkThresholds(rt: Runtime): Verdict {
  const policy = listPolicies(rt, 1, 100).items.find((item) => item.is_default);
  const action = 'Enregistrer de nouveau les seuils dans Paramètres.';
  if (!policy) return failed('Aucune politique par défaut.', action);
  const today = rt.today();
  const days = policy.thresholds.map((item) => item.days);
  const repeat = policy.repeat_expired_days;
  const reached = (left: number, lifetime = 1000) =>
    reachedThreshold(addDays(today, left - lifetime), addDays(today, left), today, days, repeat);
  const right =
    days.every((day) => reached(day) === day) &&
    reached(Math.max(...days) + 1) === null &&
    reached(-1) === -1 &&
    reached(-1 - repeat) === -1 - repeat &&
    (reached(4, 5) ?? 0) < 5;
  return right
    ? ok(`${days.length} seuils vérifiés, relance tous les ${repeat} jours.`)
    : failed('Le calcul des seuils est faux.', action);
}

function checkScheduler(rt: Runtime): Verdict {
  const { alert_time, timezone } = getAlertSettings(rt);
  // Two minutes of grace: the timer looks at the clock once a minute.
  const past = new Date(Date.parse(rt.clock.nowUtc()) - 120_000).toISOString();
  const moment = localMoment(past, timezone);
  const due = moment.time >= alert_time ? moment.date : addDays(moment.date, -1);
  const last = lastTickOn(rt);
  return last !== null && last >= due
    ? ok(`Dernier passage : ${last}.`)
    : failed(
        last ? `Dernier passage : ${last}, attendu : ${due}.` : 'Aucun passage enregistré.',
        'Redémarrer BLASON : le jour manqué est rattrapé tout de suite.',
      );
}

function checkLedger(rt: Runtime): Verdict {
  const action = 'Vérifier les droits et l’espace libre du dossier de données.';
  try {
    return rt.ledger.probe(rt.clock.nowUtc())
      ? ok('Lecture et écriture possibles.')
      : failed('Le registre des envois ne garde rien.', action);
  } catch {
    return failed('Le registre des envois est inaccessible.', action);
  }
}

async function checkSlack(rt: Runtime, outbox: Outbox, sendTest: boolean): Promise<Verdict> {
  const connectors = await rt.gate.runExclusive(() =>
    listConnectors(rt, 1, 1000).items.filter((item) => item.enabled),
  );
  if (connectors.length === 0) {
    return warning(
      'Aucun connecteur activé : aucune alerte ne part.',
      'Ajouter un connecteur Slack dans Paramètres.',
    );
  }
  for (const connector of connectors) {
    const token = connectorToken(rt, connector.secret_env);
    if (!token) {
      return failed(
        `${connector.name} : la variable ${connector.secret_env} est vide.`,
        `Placer le jeton du bot dans ${connector.secret_env} ou ${connector.secret_env}_FILE, puis redémarrer.`,
      );
    }
    try {
      const outcome = await testSlackToken(rt.transport, token);
      if (outcome.kind === 'dead') {
        return failed(
          `${connector.name} : Slack refuse le jeton (${outcome.code}).`,
          'Réinstaller l’app Slack, puis remplacer le jeton.',
        );
      }
      if (outcome.kind !== 'sent') {
        return warning(
          `${connector.name} : Slack ne répond pas (${outcome.code}).`,
          'Réessayer plus tard.',
        );
      }
    } catch (error) {
      if (!(error instanceof EgressError)) throw error;
      return warning(
        `${connector.name} : Slack est injoignable (${error.code}).`,
        'Vérifier l’accès à slack.com.',
      );
    }
    if (sendTest) {
      try {
        const id = await rt.gate.runExclusive(() =>
          createTestDelivery(rt, connector.id, undefined),
        );
        await outbox.sendNow(id);
        const delivery = await rt.gate.runExclusive(() => getDelivery(rt, id));
        if (delivery.state !== 'sent') {
          return failed(
            `${connector.name} : l’essai n’est pas arrivé (${delivery.last_error_code}).`,
            'Vérifier le canal, et y inviter le bot.',
          );
        }
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        return failed(
          `${connector.name} : aucun canal pour l’essai.`,
          'Renseigner un canal sur une équipe.',
        );
      }
    }
  }
  return ok(sendTest ? 'Jeton accepté, message d’essai envoyé.' : 'Jeton accepté.');
}

async function checkBackup(rt: Runtime): Promise<Verdict> {
  const dir = backupDir(rt.dataDir);
  const path = join(dir, `${randomUUID()}.check`);
  try {
    ensurePrivateDir(dir);
    await rt.gate.runExclusive(() => rt.db.db.backup(path));
    verifySqliteFile(path);
    return ok('Une sauvegarde temporaire se relit correctement.');
  } catch {
    return failed(
      'La sauvegarde temporaire est illisible.',
      'Vérifier l’espace libre du dossier de données.',
    );
  } finally {
    for (const suffix of ['', '-wal', '-shm']) rmSync(`${path}${suffix}`, { force: true });
  }
}

function checkRights(rt: Runtime): Verdict {
  if (process.platform === 'win32') return ok('Droits gérés par Windows.');
  const files = [
    'blason.sqlite',
    'auth.sqlite',
    'delivery-ledger.sqlite',
    join('runtime', 'mcp-token'),
    ...listManifests(rt.dataDir).map(({ id }) => join('backups', `${id}.sqlite`)),
  ].filter((name) => existsSync(join(rt.dataDir, name)));
  const open = files.filter((name) => (statSync(join(rt.dataDir, name)).mode & 0o077) !== 0);
  return open.length === 0
    ? ok('Fichiers sensibles réservés au compte de BLASON.')
    : failed(
        `Fichiers lisibles par d’autres comptes : ${open.join(', ')}.`,
        `Lancer chmod 600 sur ces fichiers, dans ${rt.dataDir}.`,
      );
}

/** Checks the installed application. Changes no entry; writes no trace of its fake key. */
export async function runDiagnostics(
  rt: Runtime,
  outbox: Outbox,
  options: { sendTest: boolean },
): Promise<DiagnosticsDto> {
  const checks: Check[] = [];
  const add = async (id: string, label: string, run: () => Promise<Verdict> | Verdict) => {
    let verdict: Verdict;
    try {
      verdict = await run();
    } catch (error) {
      if (error instanceof AppError && error.code === 'maintenance_in_progress') throw error;
      verdict = failed(
        'Le contrôle n’a pas pu aller au bout.',
        'Corriger d’abord les autres points, puis relancer.',
      );
    }
    checks.push({ id, label, ...verdict, action: verdict.action ?? null });
  };
  const locked = (run: (rt: Runtime) => Verdict) => () => rt.gate.runExclusive(() => run(rt));

  await add('database', 'Base', locked(checkDatabase));
  await add('detector', 'Détecteur de clés', locked(checkDetector));
  await add('thresholds', 'Seuils', locked(checkThresholds));
  await add('scheduler', 'Planificateur', locked(checkScheduler));
  await add('ledger', 'Registre des envois', locked(checkLedger));
  await add('slack', 'Slack', () => checkSlack(rt, outbox, options.sendTest));
  await add('backup', 'Sauvegarde', () => checkBackup(rt));
  await add('rights', 'Droits', locked(checkRights));

  const has = (status: Check['status']) => checks.some((check) => check.status === status);
  rt.diagnostics = {
    ran_at: rt.clock.nowUtc(),
    status: has('failed') ? 'failed' : has('warning') ? 'warning' : 'ok',
    checks,
  };
  return rt.diagnostics;
}
