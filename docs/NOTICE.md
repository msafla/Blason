# Notice d'utilisation

## Premier lancement

Choisissez un code de 10 caractères au moins. BLASON le redemande avant
d'appliquer une proposition de l'IA. Commencez par la fiche proposée, celle du
bot Slack, puis importez votre inventaire ou créez vos clés une à une.

BLASON tourne en permanence ou n'alerte personne : installez-le sur une machine
qui reste allumée.

## Veille

![Veille](screenshots/veille.png)

La page d'accueil répond à une question : quelle clé demande quelqu'un
maintenant ? La règle montre les échéances des 90 prochains jours ; cliquez sur
un repère pour ouvrir la fiche.

| Statut | Sens |
| --- | --- |
| Clé à saisir | aucune clé en service : indiquez ses dates |
| Expirée | la date est passée |
| Critique | 7 jours ou moins |
| Bientôt | 30 jours ou moins |
| Sans expiration | une date de revue remplace l'expiration |
| Valide | plus de 30 jours |

## Quand une clé arrive à échéance

Quatre réponses, sur Veille et sur la fiche :

- **J'ai renouvelé** : les dates de la nouvelle clé, puis le sort de l'ancienne.
  Si elle fonctionne encore, BLASON relance jusqu'à sa révocation.
- **Plus utilisée** : la clé est révoquée, la fiche rejoint les archives.
- **Corriger la date** : la date était mal saisie.
- **Supprimer** : la fiche est un doublon ou une erreur.

## Clés et fiches

![Clés](screenshots/cles.png)

Les filtres restent dans l'adresse : une vue se met en favori. **CSV** et
**Calendrier** exportent la liste filtrée.

![Fiche](screenshots/fiche.png)

La fiche garde toutes les versions et tout l'historique, avec avant et après.
Ne collez jamais la clé : BLASON refuse les formats connus et les textes qui y
ressemblent, et vide le champ. C'est un filet, pas une garantie.

## Alertes

Par défaut : 30, 14, 7, 3 et 1 jours avant, le jour même, puis chaque semaine.
**Je m'en charge** suspend les relances d'une clé expirée, 14 jours au plus. Une
alerte se ferme seule quand la clé est renouvelée, close ou supprimée. Réglages :
**Paramètres → Seuils d'alerte**. Slack : [SLACK.md](SLACK.md).

## Import

CSV ou XLSX, 5 Mo et 2 000 lignes au plus. Exemple :
[`examples/import/cles.csv`](../examples/import/cles.csv). Colonnes
obligatoires : nom, projet, application, équipe, environnement, permissions,
date d'émission, et une expiration ou une revue. Écrivez les permissions
`contents:write, packages:read`. L'aperçu n'enregistre rien. Un fichier qui
contient une clé est refusé en entier.

## Approbations

![Approbations](screenshots/approbations.png)

L'IA demande votre accord dans le terminal où vous l'avez lancée. Cet écran garde
ce qui attend encore. Lisez chaque ligne avant d'approuver, et décochez celles que vous refusez. Voir
[MCP.md](MCP.md).

## Sauvegardes

**Paramètres → Sauvegardes**. Une sauvegarde précède chaque import et chaque
restauration. Elles restent dans le volume de données : copiez-les ailleurs.

```bash
docker cp blason:/data/app/backups ./sauvegardes-blason
```

Comptes, jetons et registre des envois n'en font pas partie : restaurer ne
ressuscite pas un jeton révoqué et ne renvoie pas une alerte déjà partie.

## Vérifier BLASON

**Paramètres → Vérification** contrôle la base, le détecteur, les seuils, le
passage du jour, le registre des envois, Slack, les sauvegardes et les droits
des fichiers, et dit quoi faire en cas d'échec.
