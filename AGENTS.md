# AGENTS.md — travailler sur BLASON avec un agent de code

BLASON est un registre local de **métadonnées** de clés API, jamais des clés. Il
alerte dans Slack avant l'expiration. La spécification est dans `BLASON.md`, la
documentation dans `docs/`.

## Avant d'annoncer que c'est terminé

1. Lancez `npm run verify` et collez son résumé dans votre réponse.
2. N'ignorez, ne supprimez et n'affaiblissez aucun test pour le faire passer.
3. Un bug corrigé commence par un test qui échoue.

`npm run verify -- --only=1,4` lance des étapes choisies pendant le travail ; ce
n'est pas une preuve. Il faut Node 24, Docker, gitleaks et Chromium
(`npx playwright install chromium`).

## Carte du dépôt

| Chemin | Contenu |
| --- | --- |
| `src/shared/schemas.ts` | Schémas zod et DTO communs au serveur, au web et au MCP |
| `src/shared/secret-guard.ts` | Détecteur de clés |
| `src/server/api/table.ts` | **Tableau des routes** : niveau, schémas, opération MCP. L'OpenAPI, la matrice de droits et `/llms.txt` en dérivent |
| `src/server/routes/` | Gestionnaires, minces : ils appellent le domaine |
| `src/server/domain/` | Fiches, versions, annuaire, politiques, connecteurs, synthèse |
| `src/server/engine/` | Statuts et seuils (`expiry.ts`), alertes, passage du jour |
| `src/server/notify/` | File d'envoi, registre des envois, messages Slack |
| `src/server/mcp/` | Opérations (`operations.ts`), propositions, application en une transaction |
| `src/server/auth/` | Code local, LDAP, OIDC, sessions, jetons (`auth.sqlite`) |
| `src/server/http/egress.ts` | Seule sortie réseau des alertes |
| `src/server/db/migrations/` | Schéma SQL |
| `src/mcp/` | Serveur MCP stdio et bac à sable, processus séparé |
| `src/web/` | React ; couleurs dans `theme.css` seulement |
| `tests/` | `static unit db api auth scenarios outages backup mcp e2e` : une étape de `verify` chacun |

## Règles à ne pas casser

1. **Aucune clé n'entre.** Tout champ texte passe par le détecteur. La valeur
   refusée n'apparaît ni dans la réponse, ni dans l'audit, ni dans un journal.
2. **Pas de réseau**, sauf `slack.com` par `egress.ts`, et LDAP ou OIDC configurés.
3. **Une IA n'approuve rien.** La personne répond dans le client de l'IA
   (`src/mcp/code-mode/approval.ts`), par la commande `approve` ou à l'écran ;
   aucune opération ne le permet, et le code n'est jamais demandé dans un
   formulaire MCP. Approbations, permissions MCP, connecteurs,
   comptes, jetons, sauvegardes et imports restent hors MCP, avec un motif dans
   le tableau des routes.
4. **Toute écriture passe par `withRegistryMutation`** : transaction, révision,
   audit et événements ensemble.
5. **Pas d'attente dans une transaction** : better-sqlite3 est synchrone.
6. **Le temps vient de `rt.clock`**, et le jour civil du fuseau de l'instance.
   Aucun test n'attend, ni n'écrit dans un vrai Slack.
7. **Migrations** : jamais modifier une migration publiée.
8. **Dépendances** en versions exactes.

## Recette : ajouter une opération

1. Schéma d'entrée strict et DTO dans `src/shared/schemas.ts`.
2. Fonction dans `src/server/domain/`, avec `withRegistryMutation` si elle écrit.
3. Ligne dans `ROUTES` (`src/server/api/table.ts`) : méthode, chemin, niveau,
   schémas, et `mcp: ops('nom')` ou un motif d'exclusion.
4. Gestionnaire dans `src/server/routes/`. Le serveur refuse de démarrer si le
   tableau et les gestionnaires diffèrent.
5. Opération MCP dans `src/server/mcp/operations.ts`, avec sa permission et sa
   description.
6. Écran dans `src/web/pages/`, par `src/web/lib/api.ts`, avec son libellé dans
   `OPERATION_LABELS` (`src/shared/labels.ts`).
7. Tests : un cas de réussite et un cas refusé dans `tests/api/routes.test.ts` et
   `tests/mcp/operations.test.ts` (ils échouent tant que la route ou l'opération
   n'a pas son cas) ; un pas dans `tests/e2e/full-tour.spec.ts`, qui échoue si un
   bouton n'est jamais pressé.
8. `docs/API.md`, `docs/MCP.md`, `CHANGELOG.md`.

## Style

Interface et documentation en français ; code et commentaires en anglais. Un
commentaire dit pourquoi, pas quoi. Conventional Commits. Formatage :
`npx biome check --write <fichiers>`.
