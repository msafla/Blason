# Contribuer à BLASON

*English speakers: issues and pull requests in English are welcome.*

Une vulnérabilité se signale en privé : voir [`SECURITY.md`](SECURITY.md). Pour
une évolution importante, ouvrez d'abord une issue. Un transport MCP réseau, une
écriture de l'IA sans approbation ou l'enregistrement d'une clé seront refusés.

## Environnement

Linux, Node.js 24, npm 11, Docker et [gitleaks](https://github.com/gitleaks/gitleaks)
(sinon son image Docker).

```bash
npm ci
npx playwright install chromium
npm run dev:demo     # données fictives, http://127.0.0.1:5173
```

## Avant une pull request

```bash
npm run verify       # onze étapes, résumé dans test-results/verify.json
```

- Un bug corrigé commence par un test qui échoue.
- Aucun test n'est ignoré, supprimé ou affaibli pour passer.
- Messages au format [Conventional Commits](https://www.conventionalcommits.org/fr/).
- Une ligne dans `[Non publié]` de [`CHANGELOG.md`](CHANGELOG.md) si le changement
  concerne les utilisateurs.
- Jamais de clé, de jeton ni de donnée réelle dans le dépôt.

## Publier (mainteneur)

1. `npm version --no-git-tag-version <x.y.z>`.
2. Renommer `[Non publié]` en `[x.y.z] - AAAA-MM-JJ`.
3. Committer, puis pousser un tag annoté `vx.y.z` : `release.yml` relance
   `npm run verify`, puis publie l'image signée et la release.

Vous acceptez que votre contribution soit publiée sous licence MIT.
