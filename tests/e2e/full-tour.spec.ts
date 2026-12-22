import { readFileSync } from 'node:fs';
import { type BrowserContext, expect, type Locator, type Page, test } from '@playwright/test';
import { FORMATS } from '../helpers/keys';

/**
 * One person uses every screen, in order, on one instance. The last test
 * compares the buttons that were shown with the buttons that were pressed.
 */
test.describe.configure({ mode: 'serial' });

const CODE = 'code-de-demonstration';
const NEW_CODE = 'autre-code-de-demonstration';
const CANARY = (FORMATS.github as (next: () => number) => string)(() => 0.37);

let context: BrowserContext;
let page: Page;
const seen = new Set<string>();
const pressed = new Set<string>();
const problems: string[] = [];

/** Same action on another line, in the other order or on more lines: same button. */
const kind = (name: string): string =>
  name
    .replace(/[↑↓]/g, '')
    .trim()
    .replace(/ lignes$/, ' ligne')
    .replace(/^(Modifier|Archiver|Réactiver|Révoquer|Marquer le départ de) .+/, '$1 …')
    .replace(/\d+/g, '#');

test.beforeAll(async ({ browser }) => {
  context = await browser.newContext({ locale: 'fr-FR', viewport: { width: 1280, height: 900 } });
  await context.exposeFunction('noteSeen', (names: string[]) => {
    for (const name of names) seen.add(kind(name));
  });
  await context.exposeFunction('notePressed', (name: string) => pressed.add(kind(name)));
  await context.addInitScript(() => {
    const host = window as unknown as {
      noteSeen(names: string[]): void;
      notePressed(name: string): void;
    };
    const nameOf = (button: Element) =>
      button.getAttribute('aria-label') ??
      (button.getAttribute('aria-labelledby') || button.role === 'checkbox'
        ? (button.id ?? '')
        : (button.textContent ?? ''));
    const known = new Set<string>();
    const scan = () => {
      const names = [...document.querySelectorAll('button')]
        .filter((button) => !['checkbox', 'switch'].includes(button.getAttribute('role') ?? ''))
        .map(nameOf)
        .filter((name) => name && !known.has(name));
      for (const name of names) known.add(name);
      if (names.length > 0) host.noteSeen(names);
    };
    new MutationObserver(scan).observe(document, { childList: true, subtree: true });
    document.addEventListener(
      'click',
      (event) => {
        const button = (event.target as Element).closest('button');
        if (button) host.notePressed(nameOf(button));
      },
      true,
    );
  });
  page = await context.newPage();
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    // A refused request is part of several tests; the browser logs it by itself.
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
      problems.push(message.text());
    }
  });
});
test.afterAll(() => context.close());
test.afterEach(() => {
  expect(problems).toEqual([]);
});

const button = (name: string | RegExp, scope: Page | Locator = page) =>
  scope.getByRole('button', { name, exact: typeof name === 'string' });
const dialog = () => page.getByRole('dialog');
const heading = (name: string | RegExp) => page.getByRole('heading', { name }).first();
const nav = (name: string) =>
  page.getByRole('navigation', { name: 'Navigation principale' }).getByRole('link', { name });
const row = (text: string) => page.getByRole('row').filter({ hasText: text });
const section = (name: string) => page.getByRole('region', { name, exact: true });
const ai = async (operation: string, input: unknown) => {
  const response = await fetch('http://127.0.0.1:4328/', {
    method: 'POST',
    body: JSON.stringify({ operation, input }),
  });
  expect(response.status, await response.clone().text()).toBeLessThan(300);
};

test('chooses the local code, signs out, signs in', async () => {
  const response = await page.goto('/');
  expect(response?.headers()['content-security-policy']).toContain("script-src 'self'");
  await expect(heading('Choisissez votre code')).toBeVisible();
  await page.getByLabel('Code', { exact: true }).fill(CODE);
  await page.getByLabel('Code, une seconde fois', { exact: true }).fill('autre');
  await button('Ouvrir BLASON').click();
  await expect(page.getByText('Les deux codes diffèrent.')).toBeVisible();
  await page.getByLabel('Code, une seconde fois', { exact: true }).fill(CODE);
  await button('Ouvrir BLASON').click();
  await expect(heading('à traiter maintenant')).toBeVisible();

  await button('Se déconnecter').click();
  await page.getByLabel('Code', { exact: true }).fill('mauvais-code-saisi');
  await button('Se connecter').click();
  await expect(page.getByText('Identifiant ou code incorrect.')).toBeVisible();
  await page.getByLabel('Code', { exact: true }).fill(CODE);
  await page.keyboard.press('Enter');
  await expect(heading('2 clés à traiter maintenant')).toBeVisible();
});

test('Veille shows what is urgent first, and leads to each key', async () => {
  await expect(page.getByText(/ne sont pas parties vers Slack/)).toBeVisible();
  const lines = page.getByRole('region', { name: 'Clés par urgence' }).getByRole('listitem');
  await expect(lines.first()).toContainText('Déploiement du site');
  await expect(lines.first()).toContainText('Expirée');
  await expect(lines.nth(1)).toContainText('Critique');
  const ruler = page.getByRole('navigation', { name: /Échéances des 90/ });
  await expect(ruler.getByRole('link')).toHaveCount(7);
  await ruler.getByRole('link').first().click();
  await expect(heading('Paiements en ligne')).toBeVisible();
  await page.goBack();
  await page.getByRole('link', { name: /à révoquer/ }).click();
  await expect(row('Miroir des paquets')).toBeVisible();
  await expect(row('Déploiement du site')).toHaveCount(0);
});

test('refuses a pasted key, then records an entry with a new directory', async () => {
  await page.getByRole('link', { name: 'Nouvelle clé' }).click();
  const requests: string[] = [];
  const listen = (request: { postData(): string | null }) =>
    requests.push(request.postData() ?? '');
  page.on('request', listen);

  await page.getByLabel('Nom', { exact: true }).fill(CANARY);
  await button('Créer : application émettrice').click();
  await dialog().getByLabel('Nom', { exact: true }).fill('Météo ouverte');
  await dialog()
    .getByLabel(/Page des clés/)
    .fill('https://meteo.example.org/cles');
  await dialog()
    .getByLabel(/Durée habituelle/)
    .fill('180');
  await button('Créer', dialog()).click();
  await expect(dialog()).toHaveCount(0);
  await expect(page.getByLabel('Expire le', { exact: true })).toHaveValue('2027-06-20');

  await button('Créer : équipe').click();
  await dialog().getByLabel('Nom', { exact: true }).fill('Mobilité');
  await dialog()
    .getByLabel(/Canal Slack/)
    .fill('C0MOBILITE');
  await button('Créer', dialog()).click();
  await expect(dialog()).toHaveCount(0);
  await button('Créer : projet').click();
  await dialog().getByLabel('Nom', { exact: true }).fill('Tournées');
  await dialog().getByLabel('Équipe', { exact: true }).selectOption({ label: 'Mobilité' });
  await button('Créer', dialog()).click();
  await expect(dialog()).toHaveCount(0);
  for (const [field, name] of [
    ['responsable', 'Gaël Robin'],
    ['remplaçant', 'Hana Costa'],
  ] as const) {
    await button(`Créer : ${field}`).click();
    await dialog().getByLabel('Nom', { exact: true }).fill(name);
    await dialog().getByLabel('Équipe', { exact: true }).selectOption({ label: 'Mobilité' });
    await button('Créer', dialog()).click();
    await expect(dialog()).toHaveCount(0);
  }

  await page.getByLabel('Permission 1', { exact: true }).fill('forecast');
  await button('Ajouter une permission').click();
  await page.getByLabel('Permission 2', { exact: true }).fill('erreur');
  await button('Retirer la permission 2').click();
  await expect(page.getByLabel('Permission 2', { exact: true })).toHaveCount(0);

  await button('Enregistrer la clé').click();
  await expect(page.getByText(/Ce texte est une clé/).first()).toBeVisible();
  await expect(page.getByLabel('Nom', { exact: true })).toHaveValue('');
  page.off('request', listen);
  expect(requests.join()).not.toContain(CANARY);

  await page.getByLabel('Nom', { exact: true }).fill('Prévisions du matin');
  for (const [days, date] of [
    ['30 jours', '2027-01-21'],
    ['365 jours', '2027-12-22'],
    ['90 jours', '2027-03-22'],
  ] as const) {
    await button(days).click();
    await expect(page.getByLabel('Expire le', { exact: true })).toHaveValue(date);
  }
  await page.getByLabel(/Lien du coffre/).fill('https://coffre.example.org/entree/7');
  await page.getByLabel(/Derniers caractères/).fill('a1B2');
  await button('Enregistrer la clé').click();
  await expect(heading('Prévisions du matin')).toBeVisible();
  await expect(page.getByText('Expire dans 90 jours')).toBeVisible();
  const vault = page.getByRole('link', { name: 'Ouvrir le coffre' });
  await expect(vault).toHaveAttribute('href', 'https://coffre.example.org/entree/7');
  await expect(vault).toHaveAttribute('rel', 'noopener noreferrer');
});

test('asks for a confirmation when a text only looks like a key', async () => {
  await button('Modifier la fiche').click();
  let state = 41;
  const odd = (FORMATS.unknown as (next: () => number) => string)(() => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  });
  await dialog()
    .getByLabel(/Où la clé sert/)
    .fill(odd);
  await button('Enregistrer', dialog()).click();
  await expect(
    dialog()
      .getByText(/ressemble à une clé/)
      .first(),
  ).toBeVisible();
  await expect(dialog().getByLabel(/Où la clé sert/)).toHaveValue('');
  await dialog().getByLabel('Je confirme que ce texte n’est pas une clé', { exact: true }).click();
  await dialog()
    .getByLabel(/Où la clé sert/)
    .fill(odd);
  await button('Enregistrer', dialog()).click();
  await expect(dialog()).toHaveCount(0);
  await expect(page.getByText(odd).first()).toBeVisible();
});

test('changes, renews, closes, restores and deletes an entry', async () => {
  await button('Modifier les permissions').click();
  await dialog().getByLabel('Niveau 1', { exact: true }).selectOption('admin');
  await button('Enregistrer', dialog()).click();
  await expect(page.getByText('forecast · Administration')).toBeVisible();

  await button('Changer le lien du coffre').click();
  await dialog()
    .getByLabel(/Derniers caractères/)
    .fill('Z9y8');
  await button('Enregistrer', dialog()).click();
  await expect(page.getByText('Z9y8').first()).toBeVisible();

  await button('Corriger la date').click();
  await dialog().getByLabel('Expire le', { exact: true }).fill('2026-12-29');
  await button('Corriger', dialog()).click();
  await expect(page.getByText('Expire dans 7 jours')).toBeVisible();

  await page.getByRole('link', { name: 'J’ai renouvelé' }).click();
  await expect(heading('Renouveler Prévisions du matin')).toBeVisible();
  await button('90 jours').click();
  await button('Enregistrer le renouvellement').click();
  await expect(section('Versions').getByText('En service')).toBeVisible();
  await button('Elle est révoquée').click();
  await button('Confirmer la révocation', dialog()).click();
  await expect(section('Versions').getByText('Révoquée', { exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'J’ai renouvelé' }).click();
  await page.getByLabel('Cette clé n’expire jamais', { exact: true }).click();
  await page.getByLabel('À revoir le', { exact: true }).fill('2027-12-01');
  await page.getByLabel('Motif', { exact: true }).fill('Sans expiration chez cet émetteur');
  await page.getByText('Elle est déjà révoquée').click();
  await expect(page.getByLabel('Révoquée le', { exact: true })).toHaveValue('2026-12-22');
  await button('Enregistrer le renouvellement').click();
  await expect(page.getByText('À revoir dans 344 jours')).toBeVisible();

  await button('Plus utilisée').click();
  await expect(dialog().getByRole('link', { name: /console/ })).toBeVisible();
  await button('Clore la fiche', dialog()).click();
  await expect(section('État de la clé').getByText('Close', { exact: true })).toBeVisible();

  await button('Restaurer').click();
  await button('Restaurer la fiche', dialog()).click();
  await expect(page.getByText('Aucune clé en service')).toBeVisible();
  // A23: an entry without a key in use comes first in Veille.
  await nav('Veille').click();
  await expect(
    page.getByRole('region', { name: 'Clés par urgence' }).getByRole('listitem').first(),
  ).toContainText('Prévisions du matin');
  await page.getByRole('link', { name: 'Prévisions du matin' }).click();
  await expect(heading('Prévisions du matin')).toBeVisible();
  await page.getByRole('link', { name: 'J’ai renouvelé' }).click();
  await expect(page.getByText(/Aucune clé n’est en service/)).toBeVisible();
  await button('30 jours').click();
  await button('Enregistrer le renouvellement').click();
  await expect(page.getByText('Expire dans 30 jours')).toBeVisible();

  await section('Historique').getByText('Clôture').click();
  await expect(section('Historique').getByRole('table').first()).toBeVisible();

  await button('Supprimer').click();
  await expect(dialog().getByText(/La clé n’est pas révoquée/)).toBeVisible();
  await button('Annuler', dialog()).click();
  await expect(dialog()).toHaveCount(0);
  await button('Supprimer').click();
  await button('Supprimer la fiche', dialog()).click();
  await expect(section('État de la clé').getByText('Supprimée', { exact: true })).toBeVisible();
});

test('Archives gives an entry back, under another name when the first is taken', async () => {
  await page.goto('/credentials/new');
  await page.getByLabel('Nom', { exact: true }).fill('Prévisions du matin');
  await page
    .getByLabel('Application émettrice', { exact: true })
    .selectOption({ label: 'Météo ouverte' });
  await page.getByLabel('Projet', { exact: true }).selectOption({ label: 'Tournées' });
  await page.getByLabel('Équipe', { exact: true }).selectOption({ label: 'Mobilité' });
  await page.getByLabel('Permission 1', { exact: true }).fill('forecast');
  await button('Enregistrer la clé').click();
  await expect(heading('Prévisions du matin')).toBeVisible();

  await nav('Archives').click();
  await expect(row('Essai de traduction')).toBeVisible();
  await page.getByRole('link', { name: 'Supprimées' }).click();
  await button('Restaurer', row('Prévisions du matin')).click();
  await button('Restaurer la fiche', dialog()).click();
  await expect(
    dialog()
      .getByText(/porte déjà ce nom/)
      .first(),
  ).toBeVisible();
  await dialog().getByLabel('Nom', { exact: true }).fill('Prévisions du soir');
  await button('Restaurer la fiche', dialog()).click();
  await expect(dialog()).toHaveCount(0);
  await expect(row('Prévisions du matin')).toHaveCount(0);
});

test('Clés filters, sorts, searches and exports', async () => {
  await nav('Clés').click();
  await page.getByRole('combobox', { name: 'Statut' }).selectOption({ label: 'Expirée' });
  await expect(page.getByText('1 fiche', { exact: true })).toBeVisible();
  const csv = page.waitForEvent('download');
  await page.getByRole('link', { name: 'CSV' }).click();
  const content = readFileSync(await (await csv).path(), 'utf8');
  expect(content).toContain('Déploiement du site');
  expect(content).not.toContain('Paiements en ligne');
  const calendar = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Calendrier' }).click();
  expect(readFileSync(await (await calendar).path(), 'utf8')).toContain('BEGIN:VEVENT');
  await button('Effacer les filtres').click();

  await page.getByLabel('Sans responsable', { exact: true }).check();
  await expect(row('Import des ventes')).toBeVisible();
  await expect(row('Déploiement du site')).toHaveCount(0);
  await button('Effacer les filtres').click();

  await button(/^Clé/).click();
  await expect(page.getByRole('row').nth(1)).toContainText('Assistant interne');
  await button(/^Échéance/).click();
  await expect(page.getByRole('row').nth(1)).toContainText('Déploiement du site');

  const search = page.getByLabel('Chercher dans les clés', { exact: true });
  await search.fill(CANARY);
  await button('Chercher').click();
  await expect(page.getByText(/Ce texte est une clé/)).toBeVisible();
  expect(page.url()).not.toContain(CANARY);
  await search.fill('paiement');
  await button('Chercher').click();
  await expect(page.getByText('1 fiche', { exact: true })).toBeVisible();
  await page.getByLabel('Chercher une clé', { exact: true }).fill('certificats');
  await page.keyboard.press('Enter');
  await expect(row('DNS et certificats')).toBeVisible();
});

test('Alertes: takes one in charge, sends a failed one again', async () => {
  await nav('Alertes').click();
  await button('Je m’en charge', row('Paiements en ligne')).click();
  await expect(row('Paiements en ligne')).toHaveCount(0);
  await page.getByRole('link', { name: 'Prises en charge' }).click();
  await expect(row('Paiements en ligne')).toContainText('Utilisateur local');
  await page.getByRole('link', { name: 'Envois échoués' }).click();
  const failed = page.getByRole('row').filter({ hasText: 'channel_not_found' });
  await expect(failed.first()).toBeVisible();
  const before = await failed.count();
  await button('Renvoyer').first().click();
  await expect(failed).toHaveCount(before - 1);
});

test('Projets and Équipes: changes, archives, brings back', async () => {
  await nav('Projets').click();
  await button('Nouveau projet').click();
  await dialog().getByLabel('Nom', { exact: true }).fill('Projet d’un jour');
  await dialog().getByLabel('Équipe', { exact: true }).selectOption({ label: 'Produit' });
  await button('Créer', dialog()).click();
  await button('Archiver Projet d’un jour').click();
  await button('Réactiver Projet d’un jour').click();
  await expect(button('Archiver Projet d’un jour')).toBeVisible();
  await button('Archiver Facturation').click();
  await expect(page.getByText('Des clés actives y sont encore rattachées.')).toBeVisible();
  await button('Modifier Facturation').click();
  await dialog()
    .getByLabel(/Description/)
    .fill('Paiements, factures et relances');
  await button('Enregistrer', dialog()).click();
  await expect(page.getByText('Paiements, factures et relances')).toBeVisible();
  await button('Nouvelle application').click();
  await button('Fermer', dialog()).click();

  await nav('Équipes').click();
  await button('Nouvelle équipe').click();
  await button('Annuler', dialog()).click();
  await button('Nouvelle personne').click();
  await button('Annuler', dialog()).click();
  await button('Marquer le départ de Hana Costa').click();
  await expect(page.getByText('Hana Costa (parti)')).toBeVisible();
  await button('Réactiver Hana Costa').click();
  await expect(button('Marquer le départ de Hana Costa')).toBeVisible();
});

test('Import: refuses a file with a key, imports a clean one', async () => {
  await nav('Import').click();
  const file = page.getByLabel('Fichier CSV ou XLSX', { exact: true });
  const clean = readFileSync('examples/import/cles.csv', 'utf8');
  await file.setInputFiles({
    name: 'cles.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(clean.replace('Lecture du catalogue', CANARY)),
  });
  await button('Lire le fichier').click();
  await expect(page.getByText(/En cause : ligne 2/)).toBeVisible();
  await expect(page.getByText(CANARY)).toHaveCount(0);

  await file.setInputFiles('examples/import/cles.csv');
  await button('Lire le fichier').click();
  await button('Abandonner').click();
  await expect(section('Colonnes')).toHaveCount(0);
  await file.setInputFiles('examples/import/cles.csv');
  await button('Lire le fichier').click();
  await page.getByLabel(/^Créer les équipes/).click();
  await button('Voir l’aperçu').click();
  await expect(row('Date oubliée')).toContainText('Refusée');
  await button('Revoir les colonnes').click();
  await page.getByLabel(/^Créer les équipes/).click();
  await button('Voir l’aperçu').click();
  await button('Importer 2 clés').click();
  await expect(heading('Import terminé')).toBeVisible();
  await page.getByRole('link', { name: 'Voir les clés' }).click();
  await expect(row('Envoi des factures')).toBeVisible();
});

test('Paramètres: approves line by line, asks for the code again, rejects', async () => {
  await nav('Paramètres').click();
  const proposal = section('Inventaire du projet Application mobile');
  await proposal.getByRole('checkbox').first().click();
  // The key of line 2 needs the project of line 1.
  await expect(proposal.getByRole('checkbox').nth(1)).not.toBeChecked();
  await expect(button('Approuver 1 ligne')).toBeVisible();
  await proposal.getByRole('checkbox').nth(1).click();
  await expect(proposal.getByRole('checkbox').first()).toBeChecked();
  await proposal.getByRole('checkbox').nth(2).click();
  await fetch('http://127.0.0.1:4328/later');
  await button('Approuver 2 lignes').click();
  await dialog().getByLabel('Code', { exact: true }).fill('mauvais-code-saisi');
  await button('Confirmer et appliquer', dialog()).click();
  await expect(dialog().getByText('Identifiant ou code incorrect.')).toBeVisible();
  await dialog().getByLabel('Code', { exact: true }).fill(CODE);
  await button('Confirmer et appliquer', dialog()).click();
  await expect(proposal).toHaveCount(0);
  await expect(page.getByText('Aucune proposition en attente')).toBeVisible();

  await ai('create_team', { slug: 'equipe-b', name: 'Équipe B' });
  await ai('create_team', { slug: 'equipe-c', name: 'Équipe C' });
  await page.reload();
  const single = page.getByRole('region', { name: 'Créer une équipe' });
  await button('Refuser', single.filter({ hasText: 'Équipe B' })).click();
  await expect(single).toHaveCount(1);
  await button('Approuver', single).click();
  await expect(single).toHaveCount(0);
  await nav('Équipes').click();
  await expect(page.getByRole('cell', { name: 'Équipe C', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Équipe B', exact: true })).toHaveCount(0);
});

test('Paramètres: Slack connectors', async () => {
  await page.goto('/settings/connecteurs');
  await button('Envoyer un essai').click();
  await expect(page.getByText(/Message d’essai envoyé/)).toBeVisible();
  await button('Désactiver').click();
  await expect(page.getByText('Désactivé', { exact: true })).toBeVisible();
  await button('Activer').click();
  await expect(page.getByText('Activé', { exact: true })).toBeVisible();
  await button('Nouveau connecteur').click();
  await dialog().getByLabel('Nom', { exact: true }).fill('Slack Produit');
  await dialog()
    .getByLabel(/^Équipe/)
    .selectOption({ label: 'Produit' });
  await dialog().getByLabel('Activé', { exact: true }).click();
  await button('Créer', dialog()).click();
  await expect(page.getByText('Slack Produit')).toBeVisible();
  await button('Modifier').first().click();
  await dialog().getByLabel('À partir de', { exact: true }).selectOption('warning');
  await button('Enregistrer', dialog()).click();
  await expect(dialog()).toHaveCount(0);
});

test('Paramètres: thresholds, AI permissions, backups', async () => {
  await page.goto('/settings/seuils');
  await page.getByLabel('Heure', { exact: true }).fill('08:30');
  await button('Enregistrer l’heure').click();
  await page.reload();
  await expect(page.getByLabel('Heure', { exact: true })).toHaveValue('08:30');
  await button('Modifier les seuils').click();
  await button('Ajouter un seuil').click();
  await button('Simuler').click();
  await expect(dialog().getByText(/au prochain passage|Aucune alerte ne partirait/)).toBeVisible();
  await button('Enregistrer les seuils').click();
  await expect(page.getByRole('cell', { name: '60 jours' })).toBeVisible();
  await button('Nouvelle politique').click();
  await dialog().getByLabel('Nom', { exact: true }).fill('Clés sensibles');
  await button('Ajouter un seuil').click();
  await button('Retirer le seuil 3').click();
  await button('Enregistrer les seuils').click();
  await expect(heading('Clés sensibles')).toBeVisible();

  await page.getByRole('link', { name: 'Permissions de l’IA' }).click();
  const rotation = page.getByRole('switch', { name: 'Proposer des renouvellements' });
  await expect(rotation).not.toBeChecked();
  await rotation.click();
  await expect(rotation).toBeChecked();

  await page.getByRole('link', { name: 'Sauvegardes' }).click();
  await button('Sauvegarder maintenant').click();
  await expect(row('Manuelle')).toBeVisible();
  await button('Restaurer', row('Manuelle')).click();
  await button('Restaurer la sauvegarde', dialog()).click();
  await expect(page.getByText(/Sauvegarde restaurée/)).toBeVisible();
});

test('Paramètres: tokens, code, self-check', async () => {
  await page.goto('/settings/acces');
  await page.getByLabel('Nom du jeton', { exact: true }).fill('Supervision');
  await button('Créer un jeton').click();
  await expect(page.getByText(/blas_/).first()).toBeVisible();
  await button('C’est copié').click();
  await button('Révoquer Supervision').click();
  await expect(row('Supervision')).toHaveCount(0);
  await page.getByLabel('Code actuel', { exact: true }).fill(CODE);
  await page.getByLabel('Nouveau code', { exact: true }).fill(NEW_CODE);
  await button('Changer le code').click();
  await expect(page.getByText('Code changé.')).toBeVisible();

  await page.getByRole('link', { name: 'Vérification' }).click();
  await page.getByLabel(/message d’essai/).click();
  await button('Vérifier BLASON').click();
  const results = page.getByRole('list', { name: 'Résultats de la vérification' });
  await expect(results.getByRole('listitem')).toHaveCount(8);
  await expect(results.getByText('En échec')).toHaveCount(0);
});

const SCREENS = [
  '/',
  '/credentials',
  '/credentials/new',
  '/projects',
  '/teams',
  '/alerts',
  '/alerts?vue=envois',
  '/archives',
  '/import',
  '/settings',
  '/settings/connecteurs',
  '/settings/seuils',
  '/settings/ia',
  '/settings/sauvegardes',
  '/settings/acces',
  '/settings/verification',
];

test('A15: every text is readable, on a wide and on a narrow screen', async () => {
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const path of SCREENS) {
      await page.goto(path);
      await expect(page.getByRole('heading').first()).toBeVisible();
      await page.waitForLoadState('networkidle');
      const found = await page.evaluate(() => {
        const canvas = document.createElement('canvas').getContext('2d', {
          willReadFrequently: true,
        }) as CanvasRenderingContext2D;
        const paint = (colours: string[]) => {
          canvas.clearRect(0, 0, 1, 1);
          for (const colour of colours) {
            canvas.fillStyle = colour;
            canvas.fillRect(0, 0, 1, 1);
          }
          return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
        };
        const luminance = (rgb: number[]) => {
          const [r, g, b] = rgb.map((value) => {
            const c = value / 255;
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          }) as [number, number, number];
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const bad: string[] = [];
        for (const element of document.querySelectorAll<HTMLElement>('body *')) {
          const text = [...element.childNodes]
            .filter((node) => node.nodeType === Node.TEXT_NODE)
            .map((node) => node.textContent?.trim())
            .join('');
          if (!text || element.closest('.band, option, :disabled')) continue;
          if (element.getClientRects().length === 0) continue;
          const layers: string[] = [];
          for (let at: HTMLElement | null = element; at; at = at.parentElement) {
            layers.unshift(getComputedStyle(at).backgroundColor);
          }
          const background = ['white', ...layers];
          const values = [
            luminance(paint([...background, getComputedStyle(element).color])),
            luminance(paint(background)),
          ].sort((a, b) => a - b) as [number, number];
          const ratio = (values[1] + 0.05) / (values[0] + 0.05);
          if (ratio < 4.5) bad.push(`${ratio.toFixed(2)} ${text.slice(0, 40)}`);
        }
        if (document.documentElement.scrollWidth > window.innerWidth) bad.push('page too wide');
        return bad;
      });
      expect(found, `${path} at ${width}`).toEqual([]);
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
});

test('works with the keyboard alone', async () => {
  await page.goto('/');
  await expect(heading('à traiter')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Aller au contenu' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#contenu')).toBeFocused();

  const close = button('Plus utilisée').first();
  for (let step = 0; step < 60; step += 1) {
    if (await close.evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press('Tab');
    const outlined = await page.evaluate(() => {
      const style = getComputedStyle(document.activeElement as Element);
      return style.outlineStyle !== 'none' || style.boxShadow !== 'none';
    });
    expect(outlined, 'the focus is visible').toBe(true);
  }
  await expect(close).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog()).toBeVisible();
  for (let step = 0; step < 8; step += 1) {
    await page.keyboard.press('Tab');
    expect(await dialog().evaluate((box) => box.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog()).toHaveCount(0);
  await expect(close).toBeFocused();
});

test('hides what a role may not do, and warns in open mode', async () => {
  const me = (body: object) =>
    page.route('**/api/v1/auth/me', (route) => route.fulfill({ json: body }));
  const user = { id: 'x', display_name: 'Lecture', email: null, role: 'viewer' };
  await me({ mode: 'team', user, role: 'viewer', level: 'read', via: 'session' });
  await page.goto('/');
  await expect(page.getByText('Accès en lecture seule.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Nouvelle clé' })).toHaveCount(0);
  await expect(button('Supprimer')).toHaveCount(0);
  await page.goto('/settings');
  await expect(page.getByRole('link', { name: 'Sauvegardes' })).toHaveCount(0);
  await page.unroute('**/api/v1/auth/me');
  await me({ mode: 'open', user: null, role: 'admin', level: 'admin', via: 'open' });
  await page.goto('/');
  await expect(page.getByText(/Mode sans connexion/)).toBeVisible();
  await expect(button('Se déconnecter')).toHaveCount(0);
  await page.unroute('**/api/v1/auth/me');
});

test('every button that was shown was pressed', () => {
  const missed = [...seen].filter((name) => !pressed.has(name));
  expect(missed).toEqual([]);
});
