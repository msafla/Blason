# Changelog

Format : [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/) ;
versions : [SemVer](https://semver.org/lang/fr/).

## [Non publié]

## [1.0.0] - 2026-12-22

Première version, dérivée de CENTURION 1.2.0.

### Ajouté

- Registre des clés API sans aucune clé : fiches, versions, permissions,
  responsables, rotation, archives, historique avant / après.
- Détecteur qui refuse une clé collée dans l'API, l'interface, un import ou une
  proposition de l'IA.
- Alertes d'expiration, de revue et de révocation ; politiques de seuils ;
  rattrapage après un arrêt.
- App Slack, file d'envoi persistante, résumé du lundi.
- API `/api/v1`, `/openapi.json`, `/llms.txt`, flux d'événements à curseur.
- 38 opérations MCP, plus des lots de 50 lignes approuvés ligne par ligne.
- Approbation là où l'IA est lancée (formulaire MCP), ou par la commande
  `approve` dans un terminal ; réglage pour exiger le code.
- Trois modes de connexion : code local, équipe (LDAP, OpenID Connect), ouvert.
- Import CSV et XLSX, exports CSV et calendrier, sauvegardes et restauration.
- Autocontrôle au démarrage et à la demande.
- `npm run verify` : onze étapes, lancées aussi par la CI.
