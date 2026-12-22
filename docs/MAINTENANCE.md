# Maintenance

## Fonctionnement

Un seul processus Node sert l'interface, l'API et le moteur d'alertes. Le
serveur MCP est un second processus, lancé par l'assistant, qui parle au premier
sur la boucle locale.

Le répertoire de données (`/data/app` dans Docker) contient :

| Fichier | Contenu | Sauvegardé |
| --- | --- | --- |
| `blason.sqlite` | Registre, alertes, file d'envoi, propositions | oui |
| `auth.sqlite` | Code haché, comptes, sessions, jetons hachés | non |
| `delivery-ledger.sqlite` | Messages déjà partis | non |
| `backups/` | Sauvegardes | |

Chaque minute, BLASON vérifie si le passage du jour est dû : il calcule les
alertes et écrit les messages dans la même transaction, puis les envoie. Un jour
manqué est rattrapé au démarrage.

Une seule instance peut ouvrir un répertoire de données. Après un arrêt brutal
(coupure, `docker kill`), son verrou reste valable 30 secondes : le conteneur
redémarre avec `instance_already_running`, puis repart seul en moins d'une
minute, sans perte.

## Configuration

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `BLASON_DATA_DIR` | `~/.local/share/blason`, `/data/app` dans Docker | Données |
| `BLASON_PUBLIC_URL` | `http://127.0.0.1:4327` | Hors boucle locale : HTTPS et connexion obligatoires |
| `BLASON_TIMEZONE` | `Europe/Paris` | Fuseau au premier lancement, puis réglable |
| `BLASON_ALERT_TIME` | `09:00` | Heure au premier lancement, puis réglable |
| `BLASON_SECRET_<NOM>` ou `…_FILE` | | Secret d'un connecteur |
| `BLASON_AUTH_MODE` | `code` | `code`, `team` ou `open` |

Connexion d'équipe : [AUTH.md](AUTH.md#7-référence-des-variables).

## Développement

```bash
npm ci
npm run dev:demo      # http://127.0.0.1:5173, données fictives du 22/12/2026
npm run demo:reset -- --confirm
npm run verify        # toute la batterie
npm run build:web && npm run capture   # captures de la documentation
```

| Étape de `verify` | Dossier |
| --- | --- |
| 1 Statique | types, Biome, `tests/static`, gitleaks |
| 2 à 9 | `tests/unit`, `db`, `api`, `auth`, `scenarios`, `outages`, `backup`, `mcp` |
| 10 Interface | `tests/e2e`, Playwright |
| 11 Image | construction, Trivy, démarrage durci, `/health`, autocontrôle, MCP |

Si l'étape 11 signale une CVE corrigeable, mettez à jour l'empreinte de l'image
de base dans le `Dockerfile`. N'ajoutez pas d'exception.

## Mettre à jour une installation

```bash
docker compose pull && docker compose up -d
```

Les migrations s'appliquent au démarrage. Une version plus ancienne refuse une
base plus récente : sauvegardez avant de mettre à jour.

## Publication

Voir [CONTRIBUTING.md](../CONTRIBUTING.md). Dans GitHub, rendez la vérification
`verify` obligatoire sur la branche principale : c'est ce réglage, hors du dépôt,
qui bloque une fusion.
