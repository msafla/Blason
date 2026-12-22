BLASON — spécification technique
22 déc. 2026 · @Re3se
Base Locale : Alertes, Suivi, Obsolescence, Notifications
BLASON est un registre local des clés API. Il sait quand chaque clé expire, à quoi elle sert et qui en répond, et il prévient la bonne équipe à temps. Il n’enregistre jamais la clé elle-même.
1. Décisions et périmètre
Un blason dit à qui une chose appartient. BLASON fait de même pour chaque clé API : son projet, son équipe, son responsable et sa date de fin.
Sujet	Décision
Rôle	Registre de métadonnées sur les clés API, avec alertes avant expiration
Clé API	Jamais enregistrée, ni chiffrée, ni hachée. Une saisie qui ressemble à une clé est refusée
Coffre	Lien facultatif vers 1Password, Vault, Bitwarden, etc. BLASON ne s’y connecte jamais
Fonctionnement	Local, un conteneur Docker, http://127.0.0.1:4327. Connexion configurable : code local par défaut, LDAP, OIDC ou aucune
Socle	Copie du dépôt msafla/centurion v1.2.0, puis adaptation
API	Tout ce que fait l’interface passe par /api/v1
IA	Toutes les opérations métier sont accessibles par MCP ; une personne approuve chaque écriture
Alertes	App Slack dès la v1 ; les autres applications lisent l’API. Aucun webhook
Ce qu’une fiche contient
Information	Champ	Obligatoire
Nom de la clé	name	Oui
Projet	project	Oui
Application qui a émis la clé (GitHub, Stripe, OpenAI…)	app	Oui
Équipe propriétaire	team	Oui
Responsable et remplaçant	owner, backup_owner	Non, mais l’absence est signalée
Environnement	environment	Oui
Date d’émission	issued_on	Oui
Date de péremption	expires_on	Oui, sinon une date de revue et un motif
Permissions, avec niveau lecture, écriture ou admin	permissions[]	Oui, au moins une
Lien vers le coffre	vault_url	Non
Derniers caractères, pour reconnaître la clé	key_hint (2 à 4)	Non
Où la clé est utilisée	usage_note	Non
Hors périmètre de la v1
• Stocker, générer, tester ou renouveler une clé chez son émetteur.
• Découvrir automatiquement les clés dans les dépôts ou le cloud.
• Donner des droits différents par équipe : un lecteur voit tout le registre.
2. Socle repris de Centurion
La pile ne change pas : Node 24, TypeScript strict, Fastify 5, SQLite (better-sqlite3), zod 4, React 19, Vite, Tailwind v4, shadcn, Biome, Vitest et Playwright. Les versions restent exactes dans package.json.
Chemin dans Centurion	Sort	Travail
src/server/auth/	Repris	Préfixe de jeton blas_, cookie blason_session, portée notify ajoutée
src/server/http/	Repris	En-tête X-Blason-Request: 1
src/server/backups/, storage/	Repris	Noms de fichiers ; invariants de restauration à réécrire
src/server/db/	Adapté	withPlanMutation devient withRegistryMutation, avec une révision par objet
src/server/clock.ts	Adapté	todayParis() devient today(), fuseau configurable
src/server/domain/civil-date.ts	Repris	Ajout de diffDays
src/server/imports/	Adapté	Lecture CSV/XLSX gardée, colonnes nouvelles, détecteur de clés sur chaque cellule
src/mcp/code-mode/	Repris	Objet blason au lieu de centurion dans le bac à sable
src/mcp/catalog.ts, src/server/mcp/	Adapté	Nouvelles opérations, propositions par lot
src/web/components/ui/, lib/api.ts	Repris	Aucun changement de fond
src/web/styles.css	Adapté	Couleurs sorties dans src/web/theme.css
src/server/reports/	Retiré	Seul l’export CSV reste ; takumi-pdf et ses composants partent
Plans, contrôles, occurrences, clauses, référentiels, justificatifs, tendances	Retiré	Remplacés par le domaine des clés
Dockerfile, compose*.yaml, .github/workflows/	Repris	Noms, port 4327, secrets montés en fichiers
Le mot « centurion » apparaît 237 fois dans le code, les scripts et le déploiement : le renommage se fait en premier, dans un commit séparé.
Nouveaux modules
Chemin	Rôle
src/shared/secret-guard.ts	Détecteur de clés, partagé par le serveur et l’interface
src/server/domain/credentials.ts, versions.ts, directory.ts	Fiches, rotations, équipes, personnes, projets, applications
src/server/engine/expiry.ts	Calcul pur des statuts et des seuils, sans base ni réseau
src/server/engine/scheduler.ts	Passage quotidien et rattrapage
src/server/notify/outbox.ts	File d’envoi et reprises
src/server/notify/slack.ts	Mise en forme et envoi des messages par l’app Slack
src/server/http/egress.ts	Seul endroit autorisé à sortir sur le réseau
src/server/auth/local-code.ts	Connexion par code local, ajoutée aux fournisseurs de Centurion
src/server/notify/ledger.ts	Registre des messages déjà envoyés, hors sauvegarde
src/server/diagnostics/	Autocontrôle lancé au démarrage, par l’API ou par un bouton
Règles de Centurion qui changent
• « Pas de réseau au runtime » devient « aucun réseau sauf egress.ts, vers Slack ». Sans connecteur activé, rien ne sort.
• La péremption des propositions IA passe de 15 minutes à 24 heures, car un lot de 40 clés demande une vraie relecture.
• Un défaut à ne pas recopier : dans Centurion, config.ts fixe schemaVersion: 4 alors que migrate.ts est à 5, donc /health annonce la mauvaise version. BLASON lit CURRENT_SCHEMA_VERSION à un seul endroit.
3. Architecture
[widget]
Le serveur MCP n’a aucun accès à SQLite : il appelle l’API par la boucle locale, avec un jeton interne, comme dans Centurion.
Parcours d’une alerte
1.  Chaque jour à 09:00, le moteur calcule le seuil atteint par chaque clé.
2.  Dans une seule transaction, il crée l’alerte, l’événement et les envois à faire.
3.  La file envoie ensuite vers Slack, avec reprises en cas d’échec.
4.  Une personne prend l’alerte en charge, puis renouvelle la clé chez l’émetteur.
5.  Elle déclare la rotation dans BLASON. Les alertes de l’ancienne échéance se ferment.
Séparer l’écriture (étape 2) de l’envoi (étape 3) évite de perdre une alerte quand Slack est en panne.
4. Modèle de données
Une fiche (credentials) décrit l’usage durable : « Stripe, encaissement, production ». Une version (credential_versions) représente une clé réelle, avec ses dates. Renouveler ajoute une version : l’historique n’est jamais écrasé.
Le SQL complet est en annexe A. Il a été exécuté sur SQLite avec les cas de refus ci-dessous.
Table	Contenu	Liens
teams	Équipe, canal Slack	
people	Personne, e-mail, identifiant Slack	une équipe
projects	Projet	une équipe
apps	Application émettrice, lien vers sa console, durée de vie habituelle	
credentials	Fiche de la clé	projet, application, équipe, responsable, remplaçant
credential_versions	Dates, lien coffre, derniers caractères, état	une fiche
credential_permissions	Permission et niveau	une fiche
alert_policies	Seuils d’alerte	
alerts	Seuil atteint, gravité, prise en charge	une version
connectors	Destination et nom de la variable qui porte le secret	une équipe, ou toutes
deliveries	Envois à faire, faits ou abandonnés	alerte, connecteur
events	Flux ordonné pour les intégrations	
mcp_proposals, mcp_proposal_items	Propositions de l’IA, ligne par ligne	
mcp_policy, audit_events	Repris de Centurion	
États d’une version
État	Sens	Passage
current	Clé en service	Création ou rotation
superseded	Remplacée, mais encore active chez l’émetteur	Rotation ; une date limite de révocation revoke_by est obligatoire
revoked	Désactivée chez l’émetteur	Une personne confirme la révocation, avec la date
L’état superseded couvre un oubli courant : la nouvelle clé est en place, mais l’ancienne fonctionne toujours. BLASON relance jusqu’à la révocation.
Règles garanties par la base
• Une seule version current par fiche.
• expires_on ne peut pas précéder issued_on.
• Une clé sans expiration exige une date de revue et un motif.
• Une même alerte (version, type, échéance, seuil) ne peut exister qu’une fois.
• Un connecteur n’accepte qu’un nom de variable BLASON_SECRET_…, pas un jeton.
• Supprimer une fiche change son état, sans effacer la ligne : elle reste restaurable. Les déclencheurs no_delete de Centurion sont repris.
Supprimer, recréer, restaurer
• Supprimer libère le nom. L’unicité du nom ne porte que sur les fiches non supprimées : on peut recréer aussitôt une clé du même nom.
• Restaurer peut trouver le nom repris. L’API répond alors 409 name_taken et accepte un new_name.
• Restaurer relance les alertes. Chaque version porte un identifiant d’épisode, alert_episode. Restaurer une fiche ou changer sa date en crée un nouveau, donc le seuil déjà atteint est émis de nouveau, une seule fois. Le passage quotidien ne change jamais l’épisode.
• Clôturer se fait en un appel. close reçoit revoked_on, révoque les versions restantes et clôt la fiche dans la même transaction.
• Restaurer une fiche close donne le statut needs_version : la fiche est active, mais sans clé en service. Elle s’affiche en haut de l’écran Veille jusqu’à la saisie d’une nouvelle clé.
Ce qui n’est pas stocké
Le statut affiché (valide, à renouveler, expirée) est calculé à la lecture. Il ne peut donc pas être faux parce que l’ordinateur était éteint.
5. Moteur d’échéances
Le moteur choisit, pour chaque clé, le seuil le plus urgent déjà atteint. Il n’envoie que celui-là, même après deux semaines d’arrêt.
Échéance retenue
Version	Échéance	Type d’alerte
current avec expiration	expires_on	expiry
current sans expiration	review_on	review
superseded	revoke_by	revoke
Les dates sont des jours civils, sans heure. Le jour J compte comme critique, car l’émetteur peut couper la clé à n’importe quelle heure.
Seuils par défaut
Seuil	Gravité	Destinataires
J-30	info	Canal de l’équipe
J-14	warning	Canal et responsable
J-7, J-3, J-1	critical	Canal, responsable et remplaçant
Jour J	critical	Canal, responsable et remplaçant
Expirée, puis tous les 7 jours	critical	Canal, responsable et remplaçant
Régler les seuils
Tout ce tableau est modifiable, dans les Paramètres ou par l’API. Une politique contient de 1 à 10 seuils, chacun avec sa gravité et ses destinataires. Une fiche utilise la politique par défaut, ou la sienne.
curl -s -X PATCH "$API/alert-policies/$POLICY" \
  -H "Authorization: Bearer $BLASON_TOKEN" \
  -H 'Content-Type: application/json' -d '{
    "revision": 3,
    "thresholds": [
      { "days": 45, "severity": "info",     "notify": ["channel"] },
      { "days": 10, "severity": "warning",  "notify": ["channel", "owner"] },
      { "days": 2,  "severity": "critical", "notify": ["channel", "owner", "backup"] }
    ],
    "repeat_expired_days": 3
  }'
Réglage	Valeurs	Route
Seuils	1 à 10 jours différents, de 0 à 365	PATCH /alert-policies/:id
Relance après expiration	1 à 30 jours	PATCH /alert-policies/:id
Politique d’une clé	Une politique, ou celle par défaut	PATCH /credentials/:id
Heure, fuseau, jour du résumé	HH:MM, fuseau IANA, 1 à 7 ou aucun	PATCH /settings/alerts
• POST /alert-policies/:id/preview indique combien d’alertes partiraient, sans rien enregistrer.
• Un changement prend effet au passage suivant. Une clé déjà alertée peut recevoir une alerte si un nouveau seuil est déjà atteint, jamais plusieurs.
• Une valeur invalide est refusée avec 422 invalid_thresholds, et l’ancienne politique reste active.
• L’alerte « expirée » ne peut pas être désactivée. Seul son rythme se règle.
• Chaque changement est audité, avec l’ancienne et la nouvelle valeur.
Algorithme de référence
// src/server/engine/expiry.ts: pure, no clock, no database.
export function reachedThreshold(
  issuedOn: CivilDate,
  dueOn: CivilDate,
  today: CivilDate,
  thresholds: number[],   // [30, 14, 7, 3, 1, 0]
  repeatDays: number,     // 7
): number | null {
  const left = diffDays(dueOn, today);
  if (left < 0) return -1 - repeatDays * Math.floor((-left - 1) / repeatDays);

  // A 5-day token must not raise a "30 days left" alert on creation.
  const lifetime = diffDays(dueOn, issuedOn);
  const reached = thresholds
    .filter((t) => t === 0 || t < lifetime)
    .filter((t) => t >= left);
  return reached.length ? Math.min(...reached) : null;
}
Pour review et revoke, issuedOn reçoit la date où l’échéance a été fixée (colonne due_set_on). Exemple avec une clé d’un an qui expire le 20 janvier 2027 :
Jour du passage	Jours restants	Seuil émis
21 décembre 2026	30	J-30
9 janvier 2027, après un arrêt	11	J-14
20 janvier 2027	0	Jour J
21 janvier 2027	-1	Expirée
28 janvier 2027	-8	Relance
Une simulation de 20 000 calendriers d’arrêts aléatoires confirme que le seuil ne revient jamais en arrière.
Passage quotidien
1.  Un minuteur vérifie chaque minute si l’heure prévue est passée et si le jour n’a pas été traité.
2.  Au démarrage, la même vérification s’exécute : un jour manqué est rattrapé tout de suite.
3.  Le passage s’exécute dans OperationGate.runExclusive, donc jamais pendant une restauration.
4.  Une nouvelle alerte ferme la précédente de la même échéance.
5.  scheduler_state enregistre le jour traité dans la même transaction.
Créer une clé, changer sa date ou la renouveler relance le calcul pour cette seule clé. Une clé saisie à cinq jours de l’échéance alerte donc immédiatement.
Prise en charge
• Prendre en charge une alerte évite les relances tous les 7 jours tant que la clé est expirée, au plus 14 jours.
• Le seuil suivant part toujours : une prise en charge à J-14 ne masque pas J-7.
• Seule une rotation, une nouvelle date ou une clôture ferme l’alerte.
Limite
Si l’ordinateur est éteint, aucune alerte ne part. Pour des clés de production, BLASON doit tourner sur une machine allumée en permanence.
6. Notifications
BLASON prévient par une app Slack, et par elle seule. Toute autre application lit les alertes et les événements par l’API. BLASON n’envoie et ne reçoit aucun webhook.
Canal	Version	Usage	Mise en place
App Slack	v1	Un canal par équipe, messages privés au responsable	Créer l’app dans l’espace Slack avec la portée chat:write, puis l’inviter dans les canaux
Boutons de l’app Slack	v1.1	Prendre une alerte en charge depuis Slack	Socket Mode, qui fonctionne sans adresse publique
API	v1	Autre bot, script, tableau de bord	Jeton read ou notify en mode équipe
L’app Slack BLASON
BLASON a sa propre app Slack, avec son nom, son logo et son bot. Chaque organisation la crée dans son espace à partir du manifeste fourni dans le dépôt (deploy/slack-manifest.yaml) :
display_information:
  name: BLASON
  description: Prévient avant la péremption des clés API
  background_color: "#360058"
features:
  bot_user:
    display_name: BLASON
    always_online: false
oauth_config:
  scopes:
    bot:
      - chat:write
settings:
  org_deploy_enabled: false
  socket_mode_enabled: false
1.  Créer l’app sur api.slack.com/apps à partir du manifeste, puis l’installer.
2.  Placer le jeton du bot dans le fichier lu par BLASON_SECRET_SLACK_FILE.
3.  Inviter @BLASON dans le canal de chaque équipe.
4.  Renseigner l’identifiant du canal sur chaque équipe, puis lancer un essai depuis les Paramètres.
En v1, l’app écrit seulement : elle ne lit aucun message. La v1.1 active le Socket Mode pour les boutons.
Message Slack
Critique : une clé expire dans 3 jours
Déploiement CI, GitHub, production
Projet : Site vitrine · Équipe : Plateforme
Responsable : @alice · Remplaçant : @bruno
Expire le 25 décembre 2026
Permissions : contents (écriture), packages (lecture)
• Le lien vers le coffre n’est pas envoyé par défaut.
• Le lien vers la fiche n’apparaît que si BLASON_PUBLIC_URL n’est pas une adresse locale.
• Les noms saisis sont échappés (&, <, >), pour qu’un nom de clé ne puisse pas déclencher @channel.
• Au-delà de cinq alertes pour une même destination, un seul message les regroupe.
• Le lundi, chaque canal reçoit un résumé, même vide. Son absence révèle une panne.
Lire les événements par l’API
Une application appelle GET /api/v1/events?after=<seq>&feed=<feed_id>, traite la réponse, puis garde next_after et feed_id pour l’appel suivant. Une interrogation toutes les 5 minutes suffit, car les seuils se comptent en jours.
Restaurer une sauvegarde fait reculer la numérotation. BLASON crée alors un nouveau feed_id et répond 410 cursor_reset à l’ancien. L’application relit GET /alerts et GET /credentials, puis repart de zéro : elle sait qu’elle doit se resynchroniser, au lieu de manquer des événements sans le voir.
{
  "items": [
    {
      "seq": 412,
      "id": "5b1f7c0e-2d44-4f0a-9c55-7e0d3f6a1b20",
      "type": "credential.expiring",
      "created_at": "2026-12-22T08:00:00.000Z",
      "data": {
        "alert_id": "2f0c5a1e-6f0b-4b52-9d0e-0c6f6f0f9a11",
        "severity": "critical",
        "threshold": 3,
        "days_left": 3,
        "due_on": "2026-12-25",
        "credential": {
          "id": "8a4d2c7b-3f3e-4c58-8a53-5b0e6d1f7c22",
          "name": "Déploiement CI",
          "environment": "production",
          "app": "github",
          "project": "site-vitrine",
          "team": "plateforme",
          "owner": "Alice Martin"
        }
      }
    }
  ],
  "next_after": 412,
  "feed_id": "c7a1e0d2-91b3-4f7e-8a26-3d5b9f0c4e18"
}
Types d’événements : credential.created, credential.updated, credential.expiring, credential.expired, credential.review_due, credential.rotated, credential.revoke_due, credential.revoked, credential.closed, alert.acknowledged, delivery.dead.
File d’envoi
Cas	Comportement
Succès	sent. Pour Slack, il faut aussi ok: true dans la réponse
Code 429	Attendre la durée de Retry-After
Erreur réseau ou 5xx	Reprises après 1 min, 5 min, 30 min, 2 h, 6 h, puis 12 h
Jeton refusé, canal introuvable ou archivé	dead tout de suite, car une reprise ne servirait à rien
Envoi dead	Bandeau rouge dans l’interface, événement delivery.dead, autres envois non bloqués
Débit Slack	Un message par seconde et par canal
Clé renouvelée, supprimée ou close avant l’envoi	cancelled : le message ne part pas
Message déjà présent dans le registre des envois	sent, sans nouvel envoi
Contrôle juste avant l’envoi. La file relit l’état de l’alerte et de la fiche au dernier moment. Après une longue panne de Slack, seul le seuil le plus récent part, et rien ne part pour une clé déjà traitée.
Registre des envois. delivery-ledger.sqlite garde la clé de dédoublonnage de chaque message envoyé. Il est séparé de la base et exclu des sauvegardes, comme auth.sqlite dans Centurion. Une base restaurée y retrouve donc ce qui est déjà parti. La clé est calculée à partir de la version, du type, de l’échéance, du seuil, de l’épisode et du destinataire.
Messages groupés. Il reste une ligne par alerte ; les lignes envoyées ensemble partagent un message_id.
La garantie est « au moins une fois ». Un arrêt entre la réponse de Slack et l’écriture dans le registre peut produire un doublon, jamais une perte silencieuse.
7. API REST /api/v1
Toute action de l’interface est une route de l’API. Les conventions de Centurion sont gardées : JSON, validation zod stricte, pagination page et page_size, erreurs { error: { code, message, fields } }.
Accès
La connexion se choisit avec BLASON_AUTH_MODE. Les jetons d’API fonctionnent dans les modes code et team.
Mode	Pour qui	Authentification
code (défaut)	Une personne sur son poste	Code local pour ouvrir une session ; jeton Bearer blas_… pour les scripts
team	Une équipe	LDAP, OIDC (Google, Entra ID, Keycloak…) ou les deux ; trois rôles ; jetons
open	Essai et démonstration	Aucune ; les écritures exigent Origin et X-Blason-Request: 1
Portée d’un jeton	Droits
read	Lire le registre, les alertes et les événements
notify	Lire, et prendre en charge une alerte. C’est la portée d’une application Slack
write	Créer et modifier
admin	Connecteurs et sauvegardes
Clés
Route	Effet
GET /credentials	Liste filtrée
POST /credentials	Crée la fiche et sa première version
GET /credentials/:id	Fiche, version en cours, permissions, statut calculé
PATCH /credentials/:id	Modifie la fiche
PUT /credentials/:id/permissions	Remplace la liste des permissions
PATCH /credentials/:id/versions/:no	Corrige une date ou le lien vers le coffre
POST /credentials/:id/rotate	Déclare une nouvelle version
POST /credentials/:id/versions/:no/revoke	Confirme la révocation
POST /credentials/:id/close	Clôt la fiche ; refusé si une version n’est pas révoquée
GET /credentials/:id/versions	Historique des versions
GET /credentials/:id/audit-events	Qui a changé quoi, avant et après
DELETE /credentials/:id	Supprime la fiche : elle sort des listes et ses alertes s’arrêtent
POST /credentials/:id/restore	Restaure une fiche supprimée ou close
Filtres : status, project, app, team, owner, environment, level, due_before, due_after, unowned, no_expiry, search. Tri : sort=due_on par défaut.
Annuaire, alertes et intégrations
Route	Effet
GET, POST /teams · /people · /projects · /apps	Lister, créer
GET, PATCH /teams/:id, et de même pour les trois autres	Lire, modifier, archiver
GET, POST, PATCH /alert-policies	Seuils d’alerte
GET /alerts	Alertes, filtrables par state, severity, team
POST /alerts/:id/acknowledge	Prend en charge
GET /events?after=<seq>	Événements dans l’ordre, pour une application qui préfère interroger
GET, POST, PATCH /connectors	Destinations
POST /connectors/:id/test	Envoie un message d’essai
GET /deliveries?state=dead	Envois échoués
POST /deliveries/:id/retry	Relance un envoi
GET /summary	Compteurs par statut, équipe et projet
GET /search?q=	Recherche dans les fiches et l’annuaire
GET /exports/credentials.csv · /exports/calendar.ics	Exports
/imports, /backups, /mcp-policy, /mcp-proposals, /auth	Mêmes cycles que Centurion
GET /openapi.json	Contrat OpenAPI 3.1, généré depuis les schémas zod
POST /alert-policies/:id/preview	Simule des seuils sans les enregistrer
GET, PATCH /settings/alerts	Heure du passage, fuseau, jour du résumé
POST /diagnostics/run · GET /diagnostics/latest	Lance l’autocontrôle, lit le dernier résultat
Créer une clé
project, app, team et owner acceptent un identifiant ou un nom court (slug, ou e-mail pour une personne). Une IA ou un script évite ainsi quatre lectures préalables.
API=http://127.0.0.1:4327/api/v1
curl -s -X POST "$API/credentials" \
  -H "Authorization: Bearer $BLASON_TOKEN" \
  -H 'Content-Type: application/json' -d '{
    "name": "Déploiement CI",
    "project": "site-vitrine",
    "app": "github",
    "team": "plateforme",
    "owner": "alice@example.org",
    "kind": "access_token",
    "environment": "production",
    "permissions": [
      { "permission": "contents", "level": "write" },
      { "permission": "packages", "level": "read" }
    ],
    "version": {
      "issued_on": "2026-09-26",
      "expires_on": "2026-12-25",
      "vault_url": "https://vault.example.org/ui/ci-github",
      "key_hint": "x9Qf"
    }
  }'
Réponse 201, abrégée :
{
  "id": "8a4d2c7b-3f3e-4c58-8a53-5b0e6d1f7c22",
  "revision": 0,
  "status": "critical",
  "days_left": 3,
  "due_on": "2026-12-25",
  "current_version": { "version_no": 1, "state": "current" },
  "next_actions": ["rotate", "update_version"]
}
Déclarer une rotation
{
  "revision": 0,
  "version": { "issued_on": "2026-12-22", "expires_on": "2027-03-22" },
  "previous": { "action": "supersede", "revoke_by": "2026-12-24" }
}
previous.action vaut supersede, quand les deux clés coexistent, ou revoked avec revoked_on, quand l’ancienne est déjà coupée.
Statuts calculés
status	Condition, dans cet ordre
closed	Fiche close
expired	Échéance dépassée
critical	7 jours ou moins
expiring	30 jours ou moins
no_expiry	Sans expiration, revue à plus de 30 jours
valid	Tous les autres cas
needs_version s’applique à une fiche active sans clé en service. deleted n’apparaît que dans Archives, ou avec le filtre status=deleted.
Une ancienne version non révoquée ajoute revoke_pending: true, sans masquer le statut de la clé en service.
Erreurs propres à BLASON
Statut	Code	Sens
409	revision_conflict	La fiche a changé depuis sa lecture ; la relire
409	version_not_revoked	Clôture refusée
409	idempotency_conflict	Même Idempotency-Key, contenu différent
422	secret_detected	Un champ contient une clé connue
422	secret_suspected	Un champ ressemble à une clé
422	expiry_required	Ni expiration, ni date de revue
422	unknown_reference	Projet, application, équipe ou personne introuvable
401	authentication_required	Ni session ni jeton valide
409	name_taken	Le nom a été repris depuis la suppression ; envoyer new_name
410	cursor_reset	Une sauvegarde a été restaurée ; se resynchroniser
422	invalid_thresholds	Seuils en double, hors limites ou absents
Les créations et les rotations acceptent Idempotency-Key, conservée 24 heures. Un script peut donc rejouer un appel sans créer de doublon.
8. AI first
Une IA peut faire tout ce que fait l’interface, sauf approuver ses propres écritures et administrer l’instance. Le Code Mode de Centurion est repris : deux outils MCP, search_api et execute, dans un bac à sable QuickJS sans réseau ni fichiers.
Opérations de l’objet blason
Permission	Défaut	Opérations
Lecture	Activée	list_credentials, get_credential, list_versions, get_history, list_alerts, get_summary, search, list_teams, list_people, list_projects, list_apps, list_alert_policies, list_events, list_proposals, get_proposal
Exports	Activée	export_credentials_csv, export_calendar_ics
Annuaire	Désactivée	create_team, update_team, create_person, update_person, create_project, update_project, create_app, update_app
Clés	Désactivée	create_credential, update_credential, set_permissions, update_version, close_credential, delete_credential, restore_credential
Rotation	Désactivée	rotate_credential, revoke_version
Alertes	Désactivée	acknowledge_alert, create_alert_policy, update_alert_policy, update_alert_settings
Lot	Suit les permissions de chaque ligne	propose_batch
Une personne approuve là où l’IA est lancée : formulaire MCP du client, sinon commande approve au terminal (décision du 22 décembre 2026, qui remplace l’approbation par session seulement ; un réglage et le mode équipe la conservent).
Restent réservés à l’interface : permissions MCP, connecteurs, comptes, jetons, sauvegardes et import de fichier.
Propositions par lot
Centurion limite les propositions en attente à 20, une par écriture. C’est trop peu pour inventorier un parc de clés. propose_batch regroupe jusqu’à 50 lignes dans une proposition :
// "Voici l'inventaire de l'équipe Plateforme, enregistre-le."
const known = await blason.search({ query: 'github' });
return await blason.propose_batch({
  summary: "Inventaire Plateforme, 2 clés",
  items: [
    { operation: 'create_project', input: { slug: 'site-vitrine', name: 'Site vitrine', team: 'plateforme' } },
    { operation: 'create_credential', input: {
        name: 'Déploiement CI', project: 'site-vitrine', app: 'github', team: 'plateforme',
        kind: 'access_token', environment: 'production',
        permissions: [{ permission: 'contents', level: 'write' }],
        version: { issued_on: '2026-09-26', expires_on: '2026-12-25' } } },
  ],
});
• Une ligne peut utiliser un nom court créé plus haut dans le même lot.
• L’écran d’approbation montre un tableau avant/après, avec une case par ligne.
• Les lignes cochées et encore valides s’appliquent dans une seule transaction : toutes, ou aucune.
• Une ligne dont la fiche a changé passe à stale et sort du lot avant l’application, avec les lignes qui en dépendent.
• Un lot expire après 24 heures.
Limites du lot
• 50 lignes au maximum. Au-delà, l’IA envoie plusieurs lots, ou la personne importe un fichier.
• Le Code Mode de Centurion refuse plus de 20 000 caractères. 50 fiches complètes en font environ 19 800, sans compter le reste du script. BLASON relève donc cette limite à 40 000.
• Centurion applique une proposition par un appel HTTP interne, donc asynchrone, ce qu’une transaction better-sqlite3 n’accepte pas. BLASON appelle directement les fonctions métier, dans une seule transaction synchrone.
• Un redémarrage n’annule pas un lot en attente. Une restauration de sauvegarde, si.
Ce qui rend l’API facile pour une IA
• Des messages d’erreur qui disent quoi corriger, avec un code stable.
• Des noms courts acceptés partout à la place des identifiants.
• next_actions dans chaque fiche, pour connaître la suite possible.
• Des dates et des jours restants calculés par le serveur : l’IA n’a pas à compter.
• /openapi.json et /llms.txt, servis localement, pour les agents sans MCP.
• AGENTS.md à la racine, avec la recette « ajouter une opération ».
Demandes types
• « Quelles clés de production expirent avant fin janvier, par équipe ? »
• « Quelles clés ont un droit admin et pas de responsable ? »
• « J’ai renouvelé la clé Stripe ce matin, valable un an. Enregistre la rotation. »
• « Prépare le message de relance pour les trois équipes en retard. »
Protection contre les instructions cachées
Un nom de clé ou une note peut contenir une phrase destinée à tromper l’IA. Les sorties restent marquées trust: untrusted_data et nettoyées, comme dans Centurion. L’approbation humaine limite les dégâts si l’IA se laisse tromper.
9. Sécurité
Le registre ne contient aucune clé, mais il reste sensible : il indique quelles clés ont des droits élevés et où les trouver.
Empêcher l’enregistrement d’une clé
Le détecteur s’applique à tous les champs texte de toutes les entrées : API, interface, import et MCP.
Niveau	Détection	Effet
Connu	Préfixes et formats connus : GitHub, GitLab, Slack, AWS, Stripe, OpenAI, Anthropic, Google, npm, JWT, clé privée PEM, jeton blas_	Refus secret_detected, sans dérogation
Suspect	Segment d’au moins 20 caractères mêlant lettres et chiffres, peu répétitif, hors UUID	Refus secret_suspected, sauf acknowledge_not_secret: true
• La valeur refusée n’apparaît ni dans la réponse, ni dans l’audit, ni dans un journal. L’erreur donne seulement le nom du champ.
• L’interface vérifie avant l’envoi et vide le champ.
• vault_url n’est soumis qu’au niveau « connu », car les coffres utilisent de longs identifiants.
• key_hint est limité à 4 caractères.
Mesures sur un prototype, avec des clés synthétiques :
Type de clé	Essais	Détectées
5 formats connus (GitHub, AWS, sk-, Slack, Stripe)	10 000	100 %
Inconnue, 32 caractères alphanumériques	5 000	99,7 %
Inconnue, 32 caractères hexadécimaux	5 000	99,98 %
Inconnue, base64url de 32 octets	5 000	87 %
Le détecteur est un filet, pas une garantie. Et si une personne colle une clé dans une conversation avec une IA, le fournisseur du modèle l’a déjà reçue, même si BLASON la refuse ensuite. Il faut alors révoquer cette clé.
Lien vers le coffre
• Schémas acceptés : https:// et op://. javascript:, data: et file: sont refusés.
• Une URL avec identifiant et mot de passe intégrés est refusée.
• Le lien s’ouvre avec rel="noopener noreferrer". BLASON ne l’appelle jamais.
Secrets de BLASON
Le jeton de l’app Slack est lui-même une clé. Il est fourni par variable d’environnement ou fichier monté ; la base ne garde que le nom de la variable.
À la première installation, BLASON propose de créer sa propre fiche pour ce jeton.
Sorties réseau
• Une seule destination autorisée : slack.com, en HTTPS.
• Redirections refusées, délai de 10 secondes, réponse lue jusqu’à 64 Kio.
Connexion et approbation
Dans Centurion, le mode local n’a aucune connexion. Un agent IA qui dispose d’un terminal peut donc approuver ses propositions, ou écrire directement par l’API sans passer par une proposition. Un code demandé seulement à l’approbation ne fermerait que la première porte. BLASON protège donc toute l’API.
Action	Session ouverte avec le code	Jeton d’API	Serveur MCP
Lire	Oui	Selon la portée	Oui
Écrire	Oui	Selon la portée	Proposition seulement
Approuver une proposition IA	Oui	Non	Seulement la réponse d’une personne dans le client, en mode code
Changer les permissions MCP, créer un jeton	Oui	Non	Non
• La personne choisit le code au premier lancement : 10 caractères au moins, stocké haché avec scrypt dans auth.sqlite.
• Cinq échecs bloquent la connexion pendant 15 minutes.
• La session dure 12 heures. Approuver un lot redemande le code si la dernière saisie date de plus de 15 minutes.
• Seuls /health, la page de connexion et /auth/config répondent sans session ni jeton.
• Le mode open affiche un bandeau permanent et désactive toute écriture par MCP.
Limite. Un agent qui a accès à Docker peut lire ou modifier le volume, donc contourner le code. Pour l’exclure, faire tourner BLASON sous un autre compte ou sur une autre machine. Il ne faut jamais donner le code ni un jeton write à une IA.
La connexion se règle par variables d’environnement, et non par l’API : un jeton volé ne doit pas pouvoir désactiver la protection. L’API permet de lire le mode en cours.
Menaces et réponses
Menace	Réponse	Risque restant
Page web hostile ouverte sur le poste	Contrôles Host, Origin et en-tête dédié, repris de Centurion	Faible
Autre programme du poste	Session ou jeton exigé dans les modes code et team	Accès direct aux fichiers ; mode open
Vol du fichier SQLite	Pas de clé dedans ; droits 0600 ; chiffrement du disque conseillé	Cartographie des accès exposée
Clé collée par erreur	Détecteur	Formats inconnus
IA trompée	Propositions approuvées par une personne	Approbation sans relecture
Alerte perdue	File persistante, dead visible, résumé du lundi	Machine éteinte
Agent IA avec accès au terminal	Code local, approbation par session seulement	Accès à Docker et au volume
Le journal d’audit refuse les modifications par l’application, mais une personne qui a accès au fichier peut l’altérer. Il ne constitue pas une preuve pour un auditeur, comme dans Centurion.
10. Interface et charte
[chart]
L’accueil répond à une seule question : quelle clé faut-il traiter maintenant, et qui s’en charge ?
Écrans
Écran	Contenu
Veille (/)	Bandeau de synthèse, puis clés triées par urgence
Clés (/credentials)	Tableau complet, filtres, export CSV
Fiche (/credentials/:id)	Dates, permissions, responsable, bouton « Ouvrir le coffre », versions, historique
Nouvelle clé	Une page. Les préréglages 30, 90 et 365 jours remplissent la péremption
Rotation	Nouvelles dates, puis sort de l’ancienne clé
Projets, Équipes	Annuaire et clés rattachées
Alertes	En cours, prises en charge, envois échoués
Paramètres	Connecteurs, approbations IA, permissions MCP, seuils, sauvegardes, jetons
Quand une clé expire
Elle reste dans la liste, tout en haut de l’écran Veille, en rouge. Slack relance chaque semaine jusqu’à ce qu’une personne choisisse une action.
Bouton	Quand l’utiliser	Effet
J’ai renouvelé	Une nouvelle clé existe	Demande les nouvelles dates ; la clé redevient valide et l’ancienne passe dans l’historique
Plus utilisée	La clé ne sert plus	Demande la date de révocation, clôt la fiche et la range dans Archives
Corriger la date	La date saisie était fausse	Recalcule le statut et les alertes
Supprimer	Fiche en double ou créée par erreur	Retire la fiche des listes et arrête ses alertes
Les quatre boutons sont disponibles à tout moment, pas seulement après l’expiration.
Une fiche supprimée reste restaurable depuis Archives, avec son historique. Si sa clé n’est pas révoquée, l’interface avertit avant de supprimer : la clé fonctionne peut-être encore chez l’émetteur, et plus personne ne sera relancé. La v1 ne propose pas d’effacement définitif.
Couleurs
Le mot « Forge » n’apparaît ni dans le dépôt Centurion, ni sur msafla.fr, ni sur ms-securityconsulting.fr. Les valeurs ci-dessous sont donc celles de Centurion, en attendant le lien ou les codes de la Forge.
Token	Valeur	Usage	Contraste mesuré
brand-primary	#451DC7	Actions, liens, sélection	9,3 avec du texte blanc
brand-deep	#360058	Bandeau	16,2 avec du texte blanc
brand-accent	#04F06A	Accent sur fond sombre seulement	10,5 sur brand-deep ; 1,5 sur blanc, donc interdit
ink	#111111	Texte	
text-secondary	#625B70	Métadonnées	6,5 sur blanc
surface	#FFFFFF	Tableaux et fiches	
surface-soft	#F7F5FC	Fond de page	
border	#E5E0F0	Filets	
status-expired, status-critical	#991B1B sur #FEF2F2	Expirée, 7 jours ou moins	7,6
status-expiring	#78350F sur #FFFBEB	30 jours ou moins	8,7
status-valid	#065F46 sur #ECFDF5	Valide	7,3
status-neutral	#334155 sur #F1F5F9	Sans expiration, close	9,5
/* src/web/theme.css: the only file that contains colour values. */
:root {
  --brand-primary: #451dc7;
  --brand-deep: #360058;
  --brand-accent: #04f06a;
  --ink: #111111;
  --text-secondary: #625b70;
  --surface: #ffffff;
  --surface-soft: #f7f5fc;
  --border-brand: #e5e0f0;
  --status-danger-fg: #991b1b;  --status-danger-bg: #fef2f2;
  --status-warning-fg: #78350f; --status-warning-bg: #fffbeb;
  --status-valid-fg: #065f46;   --status-valid-bg: #ecfdf5;
  --status-neutral-fg: #334155; --status-neutral-bg: #f1f5f9;
}
Passer aux couleurs de la Forge revient à remplacer ce seul fichier. Un test refuse toute couleur écrite ailleurs dans src/web, et un autre exige un contraste d’au moins 4,5.
Règles visuelles
• Poppins 300 pour les titres, 400 pour le texte, 600 pour les actions.
• Rayon de 8 px pour les panneaux, boutons en pilule, espacements par 8 px.
• Chaque état associe une couleur, une icône et un libellé.
• Verre dépoli limité à l’en-tête, au bandeau et aux dialogues, avec les replis d’accessibilité de Centurion.
• Navigation complète au clavier.
Signe proposé : un écu géométrique partagé en deux, une moitié pleine et une moitié en contour, pour la clé en service et celle qui la remplacera. Il reste lisible à 16 px, sans cadenas ni clé.
11. Configuration et déploiement
Le déploiement reste celui de Centurion : image distroless, utilisateur non-root, système de fichiers en lecture seule, port publié sur 127.0.0.1 seulement.
Variable	Défaut	Rôle
BLASON_DATA_DIR	~/.local/share/blason ; /data/app dans Docker	Données
BLASON_PUBLIC_URL	http://127.0.0.1:4327	Hors boucle locale : HTTPS et connexion obligatoires
BLASON_TIMEZONE	Europe/Paris	Fuseau au premier lancement ; ensuite, réglable par API
BLASON_ALERT_TIME	09:00	Heure au premier lancement ; ensuite, réglable par API
BLASON_SECRET_<NOM> ou BLASON_SECRET_<NOM>_FILE		Secret d’un connecteur
BLASON_AUTH_PROVIDERS, BLASON_LDAP_*, BLASON_OIDC_*	vide	Annuaire et SSO du mode team, repris de Centurion
BLASON_AUTH_MODE	code	code, team ou open. Le mode open refuse de démarrer hors boucle locale
Le port 4327 évite Centurion (4317), pour que les deux outils tournent ensemble.
services:
  blason:
    image: ghcr.io/msafla/blason:${BLASON_VERSION:-latest}
    container_name: blason
    ports:
      - "127.0.0.1:4327:4327"
    environment:
      BLASON_SECRET_SLACK_FILE: /run/secrets/slack
    secrets: [slack]
    volumes:
      - blason-data:/data
    read_only: true
    tmpfs:
      - /tmp:size=64m,mode=1777
    cap_drop: [ALL]
    security_opt:
      - no-new-privileges:true
    pids_limit: 128
    mem_limit: 512m
    restart: unless-stopped
secrets:
  slack:
    file: ./secrets/slack.txt
volumes:
  blason-data:
Le conteneur tourne avec l’UID 65532 : le fichier du secret doit lui être lisible. Le dossier secrets/ figure dans .gitignore.
Brancher une IA
claude mcp add --transport stdio blason -- \
  docker exec -i blason /nodejs/bin/node dist/mcp/server.js
Santé
GET /health renvoie status, schema_version, last_tick_on et dead_deliveries. Une supervision externe peut ainsi repérer un moteur arrêté.
12. Tests et critères d’acceptation
Une seule commande lance toute la batterie : npm run verify. La v1 est acceptée quand elle passe entièrement et que chaque critère ci-dessous a son test.
Batterie de tests
Étape	Ce qui est vérifié
1. Statique	Types, Biome, couleurs hors de theme.css, versions exactes, gitleaks
2. Unitaire	Seuils, dates, détecteur de clés, clé de dédoublonnage
3. Base	Toutes les contraintes SQL, avec un cas accepté et un cas refusé pour chacune ; migrations
4. API	Chaque route : succès, entrée invalide, droits insuffisants, conflit de révision
5. Connexion	Chaque route × chaque mode × chaque rôle × chaque portée de jeton, généré depuis le tableau des routes
6. Scénarios	Vies de clé aléatoires à graine fixe : créer, renouveler, supprimer, restaurer, changer les seuils, éteindre la machine
7. Pannes	Faux serveur Slack : 429, 5xx, ok: false, coupure, réponse perdue ; arrêt brutal à chaque étape d’envoi
8. Sauvegarde	Sauvegarder, modifier, restaurer, puis comparer alertes, envois et flux
9. MCP	Chaque opération, lot de 50, sandbox, tentative d’auto-approbation
10. Interface	Playwright : tous les écrans et tous les boutons, clavier, contrastes
11. Image	Construction, scan Trivy, démarrage durci, /health, autocontrôle
• L’horloge et Slack sont simulés : aucun test n’attend, ni n’écrit dans un vrai espace Slack.
• npm run verify s’arrête au premier échec, renvoie un code d’erreur et écrit un résumé dans test-results/verify.json.
• La CI la lance à chaque push et bloque la fusion et la publication.
• Règle dans AGENTS.md : un agent de code doit lancer npm run verify avant d’annoncer qu’il a terminé, et coller le résumé. Il ne doit ni ignorer, ni supprimer, ni affaiblir un test pour le faire passer.
• Chaque bug corrigé ajoute d’abord un test qui échoue.
Autocontrôle de l’application
L’application installée se vérifie aussi elle-même : au démarrage, avec le bouton « Vérifier BLASON » des Paramètres, ou avec POST /diagnostics/run.
Contrôle	Réussite
Base	Intégrité et clés étrangères correctes, schéma à jour
Détecteur	Une fausse clé est refusée et n’est écrite nulle part
Seuils	Les cas de référence donnent les bons résultats avec la politique active
Planificateur	Le passage du jour a eu lieu
Registre des envois	Lecture et écriture possibles
Slack	Le jeton est accepté par auth.test ; un message d’essai part seulement si on le demande
Sauvegarde	Une sauvegarde temporaire se relit correctement
Droits	Fichiers sensibles en 0600
Chaque contrôle renvoie ok, warning ou failed, avec la marche à suivre. Un échec s’affiche en bandeau et dans /health. L’autocontrôle ne modifie aucune fiche.
Critères d’acceptation
N°	Critère
A1	Une clé canari envoyée dans chaque champ texte, par API, import et MCP, ne se retrouve dans aucun fichier du répertoire de données, réponse ou journal
A2	Machine toujours allumée : chaque seuil est émis exactement une fois
A3	Arrêt de 1 à 60 jours : au redémarrage, une seule alerte par clé, au bon seuil
A4	Une clé de 5 jours n’émet ni J-30, ni J-14, ni J-7
A5	Changer la date de péremption ferme les anciennes alertes et relance le calcul
A6	Rotation simultanée par deux personnes : une réussit, l’autre reçoit revision_conflict
A7	Slack en panne 24 heures : les alertes partent au retour, sans intervention
A8	Slack répond 200 avec ok: false : l’envoi n’est pas compté comme réussi
A9	Sans connecteur activé, aucune connexion sortante
A10	Une sortie vers un autre hôte que slack.com, ou une redirection, est refusée
A11	Un jeton d’API ne peut pas approuver une proposition IA
A12	Chaque route métier a son opération MCP, ou figure dans la liste des exclusions
A13	Les lignes retenues d’un lot de 50 s’appliquent toutes ou aucune
A14	/openapi.json est valide et couvre toutes les routes
A15	Aucune couleur hors de theme.css ; contrastes d’au moins 4,5
A16	Un nom contenant <!channel> s’affiche tel quel dans Slack
A17	Passage à l’heure d’été et année bissextile : jours restants exacts
A18	Restauration d’une sauvegarde : les alertes déjà envoyées ne repartent pas
A19	Une fiche supprimée n’émet plus d’alerte ; une fois restaurée, elle retrouve son historique et son statut est recalculé
A20	Supprimer une clé puis recréer le même nom réussit ; restaurer l’ancienne renvoie name_taken
A21	Supprimer puis restaurer le même jour émet exactement une nouvelle alerte
A22	Changer une date, puis revenir à la première, émet de nouveau l’alerte, une fois
A23	Restaurer une fiche close affiche needs_version en haut de Veille
A24	Après une restauration de sauvegarde, un ancien curseur reçoit 410 cursor_reset
A25	Une clé renouvelée ou supprimée pendant une panne de Slack n’envoie rien au retour
A26	En mode code, toute route non publique répond 401 sans session ni jeton, même avec les bons en-têtes Origin
A27	Un jeton, même admin, ne peut ni approuver une proposition, ni créer un jeton, ni changer les permissions MCP
A28	Les trois modes de connexion passent la même matrice de droits
A29	Des seuils modifiés par API s’appliquent au passage suivant ; une politique invalide est refusée sans effet
A30	Un lot de 50 fiches complètes passe et survit à un redémarrage ; un lot de 51 est refusé
A31	L’autocontrôle détecte une base abîmée, un jeton Slack révoqué et un planificateur arrêté
Les critères A18, A20 à A22, A24 et A25 ont déjà été simulés sur un prototype SQLite : 10 tests sur 10 réussis, dont 200 vies de clé aléatoires sans alerte perdue ni doublée. La connexion, l’interface et Slack restent à tester sur le vrai code.
La performance se vérifie avec 5 000 fiches : liste filtrée en moins de 200 ms et passage quotidien en moins de 5 secondes, sur la machine de CI.
13. Lots de livraison
Chaque lot donne une application utilisable. Les alertes Slack arrivent au lot 3, avant l’IA, car elles portent l’essentiel de la valeur.
1.  Socle. Copie de Centurion, renommage, retrait du domaine des contrôles, theme.css, trois modes de connexion, commande npm run verify. Sortie : A26 à A28, CI verte.
2.  Registre. Schéma, détecteur de clés, annuaire, fiches, versions, rotation, suppression et restauration, écrans Clés et Fiche, export CSV. Sortie : A1, A6, A14, A15, A20, A23.
3.  Alertes. Moteur, seuils réglables par API, file et registre des envois, app Slack, flux d’événements, écran Veille, autocontrôle. Sortie : A2 à A5, A7 à A10, A16 à A19, A21, A22, A24, A25, A29, A31.
4.  IA. Opérations MCP, lots, écran d’approbation, /llms.txt. Sortie : A11 à A13, A30.
5.  Publication v1.0. Import CSV/XLSX, export calendrier, notice, captures, image signée avec SBOM.
6.  v1.1. Boutons Slack en Socket Mode, lien vers Centurion : une revue de clés terminée devient la preuve d’un contrôle.
Un lot est terminé seulement quand npm run verify passe.
14. Points à trancher
[ ] Couleurs de la Forge. Fournir le lien ou les codes. Par défaut : palette de Centurion.
[ ] Marque et GitHub. BLASON est libre sur npm et PyPI au 22 décembre 2026. Les marques (INPI, EUIPO) et GitHub restent à vérifier.
[ ] Autonomie de l’IA. Par défaut, chaque écriture est approuvée. Autoriser les prises en charge d’alerte sans approbation serait le premier assouplissement raisonnable.
[ ] Machine d’hébergement. Un poste éteint n’alerte personne. Choisir une machine allumée en permanence avant d’y inscrire des clés de production.
Annexe A. Schéma SQL
Fichier src/server/db/migrations/001_initial.sql. La table mcp_policy suit le modèle de Centurion, avec une colonne par permission de la section 8.
Deux fichiers restent hors de cette base et des sauvegardes : auth.sqlite, où le fournisseur local s’ajoute à ldap et oidc, et delivery-ledger.sqlite, dont l’unique table est sent_messages(dedupe_key TEXT PRIMARY KEY, sent_at TEXT NOT NULL).
CREATE TABLE teams (
  id               TEXT PRIMARY KEY,
  slug             TEXT NOT NULL UNIQUE,
  name             TEXT NOT NULL,
  slack_channel_id TEXT,
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  revision         INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
) STRICT;

CREATE TABLE people (
  id            TEXT PRIMARY KEY,
  display_name  TEXT NOT NULL,
  email         TEXT UNIQUE,
  slack_user_id TEXT,
  team_id       TEXT NOT NULL REFERENCES teams(id) ON DELETE RESTRICT,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','left')),
  revision      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
) STRICT;

CREATE TABLE projects (
  id          TEXT PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  team_id     TEXT NOT NULL REFERENCES teams(id) ON DELETE RESTRICT,
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  revision    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
) STRICT;

-- The application that issued the key: GitHub, Stripe, OpenAI...
CREATE TABLE apps (
  id                    TEXT PRIMARY KEY,
  slug                  TEXT NOT NULL UNIQUE,
  label                 TEXT NOT NULL,
  console_url           TEXT,
  default_lifetime_days INTEGER CHECK (default_lifetime_days BETWEEN 1 AND 3650),
  revision              INTEGER NOT NULL DEFAULT 0,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL
) STRICT;

CREATE TABLE alert_policies (
  id                  TEXT PRIMARY KEY,
  name                TEXT NOT NULL UNIQUE,
  thresholds_json     TEXT NOT NULL CHECK (json_valid(thresholds_json)),
  repeat_expired_days INTEGER NOT NULL DEFAULT 7 CHECK (repeat_expired_days BETWEEN 1 AND 30),
  is_default          INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  revision            INTEGER NOT NULL DEFAULT 0,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX alert_policies_one_default ON alert_policies(is_default) WHERE is_default = 1;

CREATE TABLE credentials (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  app_id          TEXT NOT NULL REFERENCES apps(id) ON DELETE RESTRICT,
  team_id         TEXT NOT NULL REFERENCES teams(id) ON DELETE RESTRICT,
  owner_id        TEXT REFERENCES people(id) ON DELETE RESTRICT,
  backup_owner_id TEXT REFERENCES people(id) ON DELETE RESTRICT,
  kind            TEXT NOT NULL CHECK (kind IN ('api_key','access_token','oauth_client','webhook_secret','service_account','other')),
  environment     TEXT NOT NULL CHECK (environment IN ('production','staging','development','shared')),
  usage_note      TEXT NOT NULL DEFAULT '',
  alert_policy_id TEXT REFERENCES alert_policies(id) ON DELETE RESTRICT,
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','closed','deleted')),
  revision        INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  CHECK (owner_id IS NULL OR backup_owner_id IS NULL OR owner_id <> backup_owner_id)
) STRICT;
-- A deleted entry frees its name.
CREATE UNIQUE INDEX credentials_live_name
  ON credentials(project_id, app_id, environment, name) WHERE status <> 'deleted';
CREATE INDEX credentials_team ON credentials(team_id, status);

-- One row per real key. Rotating adds a row; it never overwrites dates.
CREATE TABLE credential_versions (
  id               TEXT PRIMARY KEY,
  credential_id    TEXT NOT NULL REFERENCES credentials(id) ON DELETE RESTRICT,
  version_no       INTEGER NOT NULL CHECK (version_no >= 1),
  issued_on        TEXT NOT NULL,
  expires_on       TEXT,
  review_on        TEXT,
  no_expiry_reason TEXT,
  due_set_on       TEXT NOT NULL,
  alert_episode    TEXT NOT NULL,
  vault_url        TEXT,
  key_hint         TEXT CHECK (key_hint IS NULL OR length(key_hint) BETWEEN 2 AND 4),
  state            TEXT NOT NULL CHECK (state IN ('current','superseded','revoked')),
  revoke_by        TEXT,
  revoked_on       TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  UNIQUE (credential_id, version_no),
  CHECK (expires_on IS NULL OR expires_on >= issued_on),
  CHECK (revoked_on IS NULL OR revoked_on >= issued_on),
  CHECK ((expires_on IS NULL) = (review_on IS NOT NULL)),
  CHECK ((expires_on IS NULL) = (no_expiry_reason IS NOT NULL)),
  CHECK ((state = 'superseded') = (revoke_by IS NOT NULL AND revoked_on IS NULL)),
  CHECK ((state = 'revoked') = (revoked_on IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX credential_versions_one_current
  ON credential_versions(credential_id) WHERE state = 'current';
CREATE INDEX credential_versions_due ON credential_versions(state, expires_on, review_on, revoke_by);

CREATE TABLE credential_permissions (
  credential_id TEXT NOT NULL REFERENCES credentials(id) ON DELETE CASCADE,
  permission    TEXT NOT NULL,
  level         TEXT NOT NULL CHECK (level IN ('read','write','admin')),
  PRIMARY KEY (credential_id, permission)
) STRICT;

CREATE TABLE alerts (
  id              TEXT PRIMARY KEY,
  version_id      TEXT NOT NULL REFERENCES credential_versions(id) ON DELETE RESTRICT,
  kind            TEXT NOT NULL CHECK (kind IN ('expiry','review','revoke')),
  threshold       INTEGER NOT NULL,
  episode         TEXT NOT NULL,
  due_on          TEXT NOT NULL,
  severity        TEXT NOT NULL CHECK (severity IN ('info','warning','critical')),
  state           TEXT NOT NULL CHECK (state IN ('open','acknowledged','resolved')),
  acknowledged_by TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  UNIQUE (version_id, kind, due_on, threshold, episode)
) STRICT;
CREATE INDEX alerts_state ON alerts(state, due_on);

-- secret_env holds the NAME of an environment variable, never its value.
CREATE TABLE connectors (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL UNIQUE,
  kind         TEXT NOT NULL CHECK (kind = 'slack'),
  enabled      INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  secret_env   TEXT NOT NULL
               CHECK (secret_env GLOB 'BLASON_SECRET_?*' AND secret_env NOT GLOB '*[^A-Z0-9_]*'),
  target       TEXT,
  team_id      TEXT REFERENCES teams(id) ON DELETE RESTRICT,
  min_severity TEXT NOT NULL DEFAULT 'info' CHECK (min_severity IN ('info','warning','critical')),
  revision     INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
) STRICT;

-- Ordered feed, read with ?after=<seq>.
CREATE TABLE events (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  id         TEXT NOT NULL UNIQUE,
  type       TEXT NOT NULL,
  data_json  TEXT NOT NULL CHECK (json_valid(data_json)),
  created_at TEXT NOT NULL
) STRICT;

-- Transactional outbox: written with the alert, sent afterwards.
CREATE TABLE deliveries (
  id              TEXT PRIMARY KEY,
  dedupe_key      TEXT NOT NULL UNIQUE,
  kind            TEXT NOT NULL CHECK (kind IN ('alert','digest','test')),
  alert_id        TEXT REFERENCES alerts(id) ON DELETE RESTRICT,
  connector_id    TEXT NOT NULL REFERENCES connectors(id) ON DELETE RESTRICT,
  target          TEXT NOT NULL,
  message_id      TEXT,
  state           TEXT NOT NULL CHECK (state IN ('pending','sent','dead','cancelled')),
  attempts        INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  last_error_code TEXT,
  sent_at         TEXT,
  created_at      TEXT NOT NULL,
  CHECK ((kind = 'alert') = (alert_id IS NOT NULL))
) STRICT;
CREATE INDEX deliveries_due ON deliveries(state, next_attempt_at);

CREATE TABLE idempotency_keys (
  key           TEXT PRIMARY KEY,
  request_hash  TEXT NOT NULL,
  response_json TEXT NOT NULL,
  expires_at    TEXT NOT NULL
) STRICT;

-- Renewed by every restore: tells API clients that their cursor is void.
CREATE TABLE instance_state (
  id      INTEGER PRIMARY KEY CHECK (id = 1),
  feed_id TEXT NOT NULL
) STRICT;

CREATE TABLE alert_settings (
  id             INTEGER PRIMARY KEY CHECK (id = 1),
  alert_time     TEXT NOT NULL CHECK (alert_time GLOB '[0-2][0-9]:[0-5][0-9]' AND alert_time < '24:00'),
  timezone       TEXT NOT NULL,
  digest_weekday INTEGER CHECK (digest_weekday BETWEEN 1 AND 7),
  revision       INTEGER NOT NULL DEFAULT 0,
  updated_at     TEXT NOT NULL
) STRICT;

CREATE TABLE scheduler_state (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  last_tick_on TEXT,
  last_tick_at TEXT
) STRICT;
INSERT INTO scheduler_state (id) VALUES (1);

-- Batched proposals: one approval screen, one decision per line.
CREATE TABLE mcp_proposals (
  id             TEXT PRIMARY KEY,
  tool           TEXT NOT NULL,
  summary        TEXT NOT NULL,
  arguments_hash TEXT NOT NULL,
  state          TEXT NOT NULL CHECK (state IN ('pending','applied','rejected','expired')),
  expires_at     TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
) STRICT;

CREATE TABLE mcp_proposal_items (
  proposal_id   TEXT NOT NULL REFERENCES mcp_proposals(id) ON DELETE CASCADE,
  item_no       INTEGER NOT NULL,
  operation     TEXT NOT NULL,
  payload_json  TEXT NOT NULL CHECK (json_valid(payload_json)),
  diff_json     TEXT NOT NULL CHECK (json_valid(diff_json)),
  target_id     TEXT,
  base_revision INTEGER,
  state         TEXT NOT NULL CHECK (state IN ('pending','applied','rejected','stale')),
  result_json   TEXT,
  PRIMARY KEY (proposal_id, item_no)
) STRICT;

-- Same principle as CENTURION: append-only, written in the same transaction.
CREATE TABLE audit_events (
  id            TEXT PRIMARY KEY,
  entity_type   TEXT NOT NULL,
  entity_id     TEXT NOT NULL,
  credential_id TEXT REFERENCES credentials(id) ON DELETE RESTRICT,
  action        TEXT NOT NULL,
  before_json   TEXT,
  after_json    TEXT,
  source        TEXT NOT NULL CHECK (source IN ('api','mcp','import','system')),
  actor         TEXT NOT NULL,
  at_utc        TEXT NOT NULL
) STRICT;
CREATE INDEX audit_events_scope ON audit_events(credential_id, at_utc, id);

CREATE TRIGGER audit_events_no_update BEFORE UPDATE ON audit_events
BEGIN SELECT RAISE(ABORT, 'audit_append_only'); END;
CREATE TRIGGER audit_events_no_delete BEFORE DELETE ON audit_events
BEGIN SELECT RAISE(ABORT, 'audit_append_only'); END;
CREATE TRIGGER credentials_no_delete BEFORE DELETE ON credentials
BEGIN SELECT RAISE(ABORT, 'credential_delete_forbidden'); END;
CREATE TRIGGER credential_versions_no_delete BEFORE DELETE ON credential_versions
BEGIN SELECT RAISE(ABORT, 'version_delete_forbidden'); END;