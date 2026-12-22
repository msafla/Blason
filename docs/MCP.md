# BLASON avec une IA

Une IA fait tout ce que fait l'interface, sauf approuver ses propres écritures
et administrer l'instance. Chaque écriture est une **proposition** : rien ne
change avant votre approbation dans **Paramètres → Approbations IA**.

> Ce que lit l'assistant peut partir chez le fournisseur de son modèle. Ne
> collez jamais une clé dans une conversation : elle serait déjà transmise,
> même si BLASON la refuse ensuite. Il faudrait la révoquer.

## Brancher

```bash
# Claude Code
claude mcp add --transport stdio blason -- \
  docker exec -i blason /nodejs/bin/node dist/mcp/server.js
```

```toml
# Codex, ~/.codex/config.toml
[mcp_servers.blason]
command = "docker"
args = ["exec", "-i", "blason", "/nodejs/bin/node", "dist/mcp/server.js"]
```

```toml
# Mistral Vibe, ~/.vibe/config.toml
[[mcp_servers]]
name = "blason"
transport = "stdio"
command = "docker"
args = ["exec", "-i", "blason", "/nodejs/bin/node", "dist/mcp/server.js"]
```

Depuis les sources, remplacez la commande par `sh scripts/mcp-stdio.sh`, avec
`BLASON_DATA_DIR` si ce n'est pas la démo.

## Deux outils

- `search_api` : décrit les opérations et leurs types.
- `execute` : lance un script JavaScript qui appelle l'objet `blason`, dans un
  bac à sable QuickJS sans réseau ni fichiers.

```js
const late = await blason.list_credentials({ status: 'expired' });
return late.items.map((key) => `${key.name} : ${key.team.name}`);
```

## Permissions

Réglées dans **Paramètres → Permissions de l'IA** ; relancez l'assistant après
un changement.

| Permission | Défaut | Opérations |
| --- | --- | --- |
| Lecture | activée | `list_credentials`, `get_credential`, `list_versions`, `get_history`, `list_alerts`, `get_summary`, `search`, `list_teams`, `list_people`, `list_projects`, `list_apps`, `list_alert_policies`, `list_events`, `list_proposals`, `get_proposal` |
| Exports | activée | `export_credentials_csv`, `export_calendar_ics` |
| Annuaire | désactivée | `create_team`, `update_team`, `create_person`, `update_person`, `create_project`, `update_project`, `create_app`, `update_app` |
| Clés | désactivée | `create_credential`, `update_credential`, `set_permissions`, `update_version`, `close_credential`, `delete_credential`, `restore_credential` |
| Rotation | désactivée | `rotate_credential`, `revoke_version` |
| Alertes | désactivée | `acknowledge_alert`, `create_alert_policy`, `update_alert_policy`, `update_alert_settings` |

`propose_batch` suit les permissions de chacune de ses lignes. En mode `open`,
aucune écriture n'est proposée.

## Proposer un lot

```js
return await blason.propose_batch({
  summary: 'Inventaire Plateforme',
  items: [
    { operation: 'create_project', input: { slug: 'site-vitrine', name: 'Site vitrine', team: 'plateforme' } },
    { operation: 'create_credential', input: {
        name: 'Déploiement CI', project: 'site-vitrine', app: 'github', team: 'plateforme',
        kind: 'access_token', environment: 'production',
        permissions: [{ permission: 'contents', level: 'write' }],
        version: { issued_on: '2026-12-22', expires_on: '2027-03-22' } } },
  ],
});
```

- 50 lignes au plus ; une ligne peut utiliser un nom court créé plus haut.
- Vous cochez les lignes à garder : elles s'appliquent toutes, ou aucune.
- Une ligne dont la fiche a changé sort du lot, avec celles qui en dépendent.
- Un lot expire après 24 heures. Restaurer une sauvegarde l'annule.

## Demandes types

- « Quelles clés de production expirent avant fin janvier, par équipe ? »
- « Quelles clés ont un droit admin et pas de responsable ? »
- « J'ai renouvelé la clé Stripe ce matin, valable un an. »

## Limites de la protection

Un nom de clé peut contenir une phrase destinée à tromper l'IA : les réponses
sont marquées `untrusted_data`, et votre relecture reste la vraie barrière. Un
agent qui a accès à Docker peut lire ou modifier le volume de données, donc
contourner le code. Pour l'exclure, hébergez BLASON sous un autre compte ou sur
une autre machine.
