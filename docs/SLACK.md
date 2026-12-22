# Brancher Slack

BLASON a sa propre app Slack, que chaque organisation crée dans son espace.
Elle écrit seulement : elle ne lit aucun message.

1. Ouvrez <https://api.slack.com/apps>, **Create New App**, **From a manifest**,
   et collez [`deploy/slack-manifest.yaml`](../deploy/slack-manifest.yaml).
2. **Install to Workspace**, puis copiez le *Bot User OAuth Token* (`xoxb-…`).
3. Donnez-le au serveur, jamais à l'interface :

   ```bash
   mkdir -p secrets
   read -rs TOKEN && printf %s "$TOKEN" > secrets/slack.txt && unset TOKEN
   sudo chown 65532 secrets/slack.txt && sudo chmod 400 secrets/slack.txt
   docker compose up -d --force-recreate
   ```

   Le conteneur tourne avec l'UID 65532 : le fichier doit lui être lisible.
4. Dans Slack, invitez le bot dans le canal de chaque équipe : `/invite @BLASON`.
5. Dans BLASON, **Équipes** : renseignez l'identifiant du canal (`C0…`, en bas
   des détails du canal). Pour les messages directs, renseignez aussi
   l'identifiant Slack de chaque personne (`U0…`).
6. **Paramètres → Connecteurs Slack** : créez un connecteur, puis **Envoyer un
   essai**.

Créez aussi la fiche de ce jeton : c'est une clé comme les autres.

## Ce qui est envoyé

Le nom de la clé, son application, son environnement, son projet, son équipe,
ses responsables, ses permissions et sa date. Jamais le lien du coffre. Le lien
vers la fiche n'apparaît que si `BLASON_PUBLIC_URL` n'est pas une adresse locale.

- Au-delà de cinq alertes pour un même canal, un seul message les regroupe.
- Le lundi, chaque canal reçoit un résumé, même vide : son absence révèle une
  panne.
- Slack en panne : BLASON réessaie, et abandonne les messages devenus inutiles.
- Après un arrêt brutal, un message peut exceptionnellement partir deux fois ;
  il n'en manque jamais.

## Quand un envoi échoue

**Alertes → Envois échoués** donne la cause ; **Renvoyer** relance après
correction.

| Code | Que faire |
| --- | --- |
| `channel_not_found`, `not_in_channel` | vérifier l'identifiant du canal, inviter le bot |
| `invalid_auth`, `token_revoked`, `account_inactive` | réinstaller l'app, remplacer `secrets/slack.txt` |
| `missing_scope` | l'app doit avoir `chat:write` : reprendre le manifeste |
| `secret_missing` | la variable du connecteur est vide sur le serveur |
