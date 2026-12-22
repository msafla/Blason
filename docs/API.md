# API de BLASON

Tout ce que fait l'interface passe par cette API, sous `/api/v1`. Sa
description complète est servie par BLASON lui-même : `/openapi.json` (OpenAPI
3.1) et `/llms.txt` (pour un agent sans MCP).

## Se connecter

Créez un jeton dans **Paramètres → Accès et jetons**. Portées : `read`,
`notify` (lecture et prise en charge des alertes), `write`, `admin`.

```bash
export BLASON_TOKEN=blas_...
curl -fsS "http://127.0.0.1:4327/api/v1/credentials?status=critical" \
  -H "Authorization: Bearer $BLASON_TOKEN"
```

Un jeton ne peut ni approuver une proposition de l'IA, ni créer un jeton, ni
changer les permissions de l'IA : `403 session_required`. Ne donnez jamais de
jeton `write` à une IA.

## Règles communes

- Un champ inconnu est refusé.
- `team`, `project`, `app`, `owner` acceptent l'identifiant, le nom court, ou
  l'e-mail d'une personne.
- Les dates sont civiles (`2026-12-25`), les instants en UTC.
- Une modification envoie la `revision` lue. Si la fiche a changé depuis :
  `409 revision_conflict`.
- Listes : `page`, `page_size` (100 au plus), réponse `{ items, page, page_size, total }`.
- `Idempotency-Key` sur un `POST` : un second envoi identique dans les
  24 heures rend la première réponse, sans agir deux fois.
- Erreur : `{ "error": { "code", "message", "fields" } }`. Le `code` est stable.
- **Une clé envoyée dans un champ texte est refusée** : `secret_detected`, sans
  dérogation, pour un format connu ; `secret_suspected` pour un texte aléatoire,
  sauf `"acknowledge_not_secret": true`. L'erreur nomme le champ, jamais la
  valeur.

## Enregistrer une clé

```bash
curl -fsS -X POST http://127.0.0.1:4327/api/v1/credentials \
  -H "Authorization: Bearer $BLASON_TOKEN" -H 'Content-Type: application/json' \
  -d '{
    "name": "Déploiement CI", "project": "site-vitrine", "app": "github",
    "team": "plateforme", "owner": "alice@example.org",
    "kind": "access_token", "environment": "production",
    "permissions": [{ "permission": "contents", "level": "write" }],
    "version": { "issued_on": "2026-12-22", "expires_on": "2027-03-22" }
  }'
```

Une clé sans expiration remplace `expires_on` par `review_on` et
`no_expiry_reason`.

## Renouveler

`POST /credentials/:id/rotate` avec la nouvelle `version` et le sort de
l'ancienne : `{ "action": "supersede", "revoke_by": "2026-12-24" }` si elle
fonctionne encore, `{ "action": "revoked", "revoked_on": "2026-12-22" }` sinon.

## Suivre les événements

`GET /events?after=<next_after>&feed=<feed_id>`, puis gardez `next_after` et
`feed_id` pour l'appel suivant. Toutes les 5 minutes suffisent. Après la
restauration d'une sauvegarde, l'ancien flux répond `410 cursor_reset` : relisez
`/alerts` et `/credentials`, puis repartez sans curseur.

## Supervision

`GET /health` répond sans connexion : `status` (`ok` ou `degraded`),
`schema_version`, `last_tick_on`, `dead_deliveries`, `diagnostics`. Alertez si
`last_tick_on` a plus d'un jour : le moteur est arrêté.

## Référence des routes

Chemins relatifs à `/api/v1`, sauf ceux du service. La colonne Portée indique
le jeton minimal ; une case MCP vide désigne une route réservée à l'interface.

### Service

| Méthode | Chemin | Portée | Opération MCP |
| --- | --- | --- | --- |
| `GET` | `/health` | aucune |  |
| `GET` | `/openapi.json` | read |  |
| `GET` | `/llms.txt` | read |  |

### Connexion

| Méthode | Chemin | Portée | Opération MCP |
| --- | --- | --- | --- |
| `GET` | `/auth/config` | aucune |  |
| `POST` | `/auth/code/setup` | aucune |  |
| `POST` | `/auth/code/login` | aucune |  |
| `POST` | `/auth/code/confirm` | read |  |
| `POST` | `/auth/code/change` | admin |  |
| `POST` | `/auth/ldap/login` | aucune |  |
| `GET` | `/auth/oidc/start` | aucune |  |
| `GET` | `/auth/oidc/callback` | aucune |  |
| `GET` | `/auth/me` | read |  |
| `POST` | `/auth/logout` | read |  |
| `GET` | `/auth/tokens` | read |  |
| `POST` | `/auth/tokens` | read |  |
| `DELETE` | `/auth/tokens/:id` | read |  |
| `GET` | `/auth/users` | admin |  |
| `PATCH` | `/auth/users/:id` | admin |  |

### Clés

| Méthode | Chemin | Portée | Opération MCP |
| --- | --- | --- | --- |
| `GET` | `/credentials` | read | `list_credentials` |
| `POST` | `/credentials` | write | `create_credential` |
| `GET` | `/credentials/:id` | read | `get_credential` |
| `PATCH` | `/credentials/:id` | write | `update_credential` |
| `PUT` | `/credentials/:id/permissions` | write | `set_permissions` |
| `PATCH` | `/credentials/:id/versions/:no` | write | `update_version` |
| `POST` | `/credentials/:id/rotate` | write | `rotate_credential` |
| `POST` | `/credentials/:id/versions/:no/revoke` | write | `revoke_version` |
| `POST` | `/credentials/:id/close` | write | `close_credential` |
| `GET` | `/credentials/:id/versions` | read | `list_versions` |
| `GET` | `/credentials/:id/audit-events` | read | `get_history` |
| `DELETE` | `/credentials/:id` | write | `delete_credential` |
| `POST` | `/credentials/:id/restore` | write | `restore_credential` |

### Annuaire

| Méthode | Chemin | Portée | Opération MCP |
| --- | --- | --- | --- |
| `GET` | `/teams` | read | `list_teams` |
| `POST` | `/teams` | write | `create_team` |
| `GET` | `/teams/:id` | read | `list_teams` |
| `PATCH` | `/teams/:id` | write | `update_team` |
| `GET` | `/people` | read | `list_people` |
| `POST` | `/people` | write | `create_person` |
| `GET` | `/people/:id` | read | `list_people` |
| `PATCH` | `/people/:id` | write | `update_person` |
| `GET` | `/projects` | read | `list_projects` |
| `POST` | `/projects` | write | `create_project` |
| `GET` | `/projects/:id` | read | `list_projects` |
| `PATCH` | `/projects/:id` | write | `update_project` |
| `GET` | `/apps` | read | `list_apps` |
| `POST` | `/apps` | write | `create_app` |
| `GET` | `/apps/:id` | read | `list_apps` |
| `PATCH` | `/apps/:id` | write | `update_app` |

### Alertes

| Méthode | Chemin | Portée | Opération MCP |
| --- | --- | --- | --- |
| `GET` | `/alert-policies` | read | `list_alert_policies` |
| `POST` | `/alert-policies` | write | `create_alert_policy` |
| `GET` | `/alert-policies/:id` | read | `list_alert_policies` |
| `PATCH` | `/alert-policies/:id` | write | `update_alert_policy` |
| `POST` | `/alert-policies/:id/preview` | read |  |
| `GET` | `/settings/alerts` | read |  |
| `PATCH` | `/settings/alerts` | write | `update_alert_settings` |
| `GET` | `/alerts` | read | `list_alerts` |
| `POST` | `/alerts/:id/acknowledge` | notify | `acknowledge_alert` |
| `GET` | `/events` | read | `list_events` |
| `GET` | `/connectors` | admin |  |
| `POST` | `/connectors` | admin |  |
| `GET` | `/connectors/:id` | admin |  |
| `PATCH` | `/connectors/:id` | admin |  |
| `POST` | `/connectors/:id/test` | admin |  |
| `GET` | `/deliveries` | read |  |
| `POST` | `/deliveries/:id/retry` | write |  |

### Lecture

| Méthode | Chemin | Portée | Opération MCP |
| --- | --- | --- | --- |
| `GET` | `/summary` | read | `get_summary` |
| `GET` | `/search` | read | `search` |
| `GET` | `/exports/credentials.csv` | read | `export_credentials_csv` |
| `GET` | `/exports/calendar.ics` | read | `export_calendar_ics` |

### Instance

| Méthode | Chemin | Portée | Opération MCP |
| --- | --- | --- | --- |
| `POST` | `/diagnostics/run` | admin |  |
| `GET` | `/diagnostics/latest` | read |  |
| `POST` | `/imports` | write |  |
| `PUT` | `/imports/:id/mapping` | write |  |
| `GET` | `/imports/:id/preview` | read |  |
| `POST` | `/imports/:id/apply` | write |  |
| `DELETE` | `/imports/:id` | write |  |
| `GET` | `/backups` | admin |  |
| `POST` | `/backups` | admin |  |
| `POST` | `/backups/:id/restore-preview` | admin |  |
| `POST` | `/backups/:id/restore` | admin |  |

### IA

| Méthode | Chemin | Portée | Opération MCP |
| --- | --- | --- | --- |
| `GET` | `/mcp-policy` | read |  |
| `PUT` | `/mcp-policy` | admin |  |
| `GET` | `/mcp-proposals` | read | `list_proposals` |
| `GET` | `/mcp-proposals/:id` | read | `get_proposal` |
| `POST` | `/mcp-proposals/:id/approve` | write |  |
| `POST` | `/mcp-proposals/:id/reject` | write |  |
