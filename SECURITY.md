# Politique de sécurité

## Signaler une vulnérabilité

N'ouvrez pas d'issue publique. Utilisez le *Private Vulnerability Reporting* de
GitHub : onglet **Security** du dépôt, puis « Report a vulnerability ». Seule la
lignée 1.0.x reçoit des correctifs.

## Ce qui est protégé

Le registre ne contient aucune clé, mais il dit lesquelles ont des droits élevés
et où les trouver.

| Menace | Réponse | Risque restant |
| --- | --- | --- |
| Page web hostile ouverte sur le poste | Contrôles `Host`, `Origin` et en-tête dédié | Faible |
| Autre programme du poste | Session ou jeton exigé (modes `code` et `team`) | Accès direct aux fichiers ; mode `open` |
| Vol du fichier SQLite | Pas de clé dedans ; droits 0600 | Cartographie des accès : chiffrez le disque |
| Clé collée par erreur | Détecteur sur chaque champ texte ; valeur ni répétée ni journalisée | Formats inconnus |
| IA trompée par un texte du registre | Propositions approuvées par une personne, dans le client de l'IA, au terminal ou à l'écran | Approbation sans relecture |
| Alerte perdue | File persistante, échecs affichés, résumé du lundi | Machine éteinte |
| Fuite par le réseau | Une seule destination, `slack.com` en HTTPS, sans redirection | Annuaire LDAP ou OIDC configuré |

## Limites à connaître

- Un agent qui a accès à Docker peut lire ou modifier le volume, donc contourner
  le code. Hébergez BLASON sous un autre compte ou sur une autre machine pour
  l'exclure.
- Approuver dans le client de l'IA ne redemande pas le code. L'historique note le
  nom du client, déclaré par lui ; il ne prouve pas qui a répondu. Un agent avec
  un terminal sur la même machine, ou une règle automatique du client, peut
  répondre à votre place. Désactivez « Approuver là où l'IA est lancée » pour
  exiger le code. Le mode équipe l'exclut toujours.
- Ne donnez jamais le code ni un jeton `write` à une IA.
- L'historique trace les changements, il n'est pas infalsifiable.
- Ce que lit un assistant peut partir chez le fournisseur de son modèle.

## Déploiement

Le conteneur tourne non-root (UID 65532), système de fichiers en lecture seule,
sans capability, port publié sur `127.0.0.1`. Hors boucle locale, BLASON refuse
de démarrer sans HTTPS ou sans connexion. La publication est bloquée si Trivy
trouve une vulnérabilité HIGH ou CRITICAL corrigeable ; l'image est signée avec
cosign, avec SBOM et provenance.
