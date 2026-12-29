# <picture><source srcset="docs/brand/blason-logo-dark.svg" media="(prefers-color-scheme: dark)"><img src="docs/brand/blason-logo.svg" alt="BLASON" width="320"></picture>

[![check](https://github.com/msafla/blason/actions/workflows/check.yml/badge.svg)](https://github.com/msafla/blason/actions/workflows/check.yml)
[![release](https://img.shields.io/github/v/release/msafla/Blason)](https://github.com/msafla/Blason/releases)
[![licence](https://img.shields.io/badge/licence-MIT-blue)](LICENSE)

Une clé API qui expire coupe un service, et personne ne savait à qui elle était.
BLASON tient le registre de vos clés sur votre machine : à quoi elles servent,
qui en répond, quand elles expirent. Il prévient dans Slack avant l'échéance.

**BLASON n'enregistre jamais la clé.** Il garde ses dates, ses permissions et un
lien vers votre coffre, et refuse une clé collée par erreur.

![Veille](docs/screenshots/veille.png)

## English summary

BLASON is a self-hosted register of API key *metadata*: owners, permissions,
expiry dates, never the key itself. It warns the right team in Slack before a
key expires, tracks each rotation until the old key is revoked, and exposes
everything through a versioned REST API and an MCP server whose writes wait for
human approval. Hardened Docker image, no telemetry. MIT licensed; documentation
in French.

## Ce que fait l'outil

- **Prévenir** : 30, 14, 7, 3 et 1 jours avant, le jour même, puis chaque
  semaine. Seuils réglables. Un arrêt de la machine est rattrapé au redémarrage,
  avec une seule alerte par clé.
- **Suivre le renouvellement** : tant que l'ancienne clé fonctionne, BLASON
  relance jusqu'à sa révocation.
- **Retrouver** : filtres, historique avant / après, exports CSV et calendrier,
  import CSV et XLSX.
- **Travailler avec une IA** : elle lit le registre et propose jusqu'à
  50 changements à la fois ; vous approuvez ligne par ligne, dans le terminal où
  elle est lancée.
- **Se vérifier** : huit contrôles au démarrage et à la demande.

## Captures d'écran

![Clés](docs/screenshots/cles.png)
![Fiche d'une clé](docs/screenshots/fiche.png)
![Approbations](docs/screenshots/approbations.png)

## Démarrer

Prérequis : Linux et Docker, sur une machine qui reste allumée.

```bash
git clone https://github.com/msafla/blason && cd blason
mkdir -p secrets && touch secrets/slack.txt   # jeton du bot Slack, facultatif
docker compose -f compose.yaml -f compose.build.yaml up -d --build
```

Ouvrez <http://127.0.0.1:4327> et choisissez votre code. BLASON n'écoute que sur
votre machine.

Une release fournit un `compose.yaml` qui épingle une image signée, avec son
SBOM ; ses notes donnent la commande de vérification.

## Documentation

| Document | Contenu |
| --- | --- |
| [Notice](docs/NOTICE.md) | Les écrans et les usages du quotidien |
| [Slack](docs/SLACK.md) | Créer l'app, placer le jeton, comprendre un échec |
| [IA et MCP](docs/MCP.md) | Claude, Codex, Mistral Vibe, permissions, lots |
| [API](docs/API.md) | Jetons, règles, exemples, toutes les routes |
| [Connexion](docs/AUTH.md) | Code local, LDAP, Google, HTTPS, rôles |
| [Maintenance](docs/MAINTENANCE.md) | Architecture, tests, configuration, publication |
| [Sécurité](SECURITY.md) | Menaces couvertes, risques restants, signalement |
| [AGENTS.md](AGENTS.md) | Pour les agents de code |

## Limites

- Une machine éteinte n'alerte personne.
- Le détecteur de clés reconnaît les formats connus et les textes aléatoires ;
  une clé d'un format inconnu peut lui échapper.
- BLASON ne renouvelle ni ne révoque aucune clé chez l'émetteur.
- Le registre est lisible par qui lit le disque : chiffrez-le.
- Linux et Docker seulement ; projet sans support garanti.

## Licence

MIT ([`LICENSE`](LICENSE)). Police Poppins sous SIL Open Font License 1.1
([`licences/Poppins-OFL.txt`](licences/Poppins-OFL.txt)).

BLASON est construit avec la forge de
[MS Security Consulting](https://ms-securityconsulting.fr), à partir du socle de
CENTURION, sous la même licence.
