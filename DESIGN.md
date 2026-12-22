# BLASON — direction artistique

Outil de travail : dense, sobre, lisible. Une seule question par écran, l'urgent
en haut.

## Où changer quoi

`src/web/theme.css` est le **seul** fichier qui contient des couleurs. Changer de
marque, c'est changer ce fichier : `tests/static` refuse une couleur écrite
ailleurs et vérifie les contrastes (4,5 pour le texte, 3 pour les bordures de
champ). `src/web/styles.css` expose ces variables à Tailwind.

| Variable | Valeur | Usage |
| --- | --- | --- |
| `--brand-primary` | `#451DC7` | Actions, liens, sélection |
| `--brand-deep` | `#360058` | Bandeau de Veille |
| `--brand-accent` | `#04F06A` | Repères sur fond sombre seulement |
| `--ink`, `--text-secondary` | `#111111`, `#625B70` | Textes |
| `--surface`, `--surface-soft` | `#FFFFFF`, `#F7F5FC` | Fonds |
| `--status-*-fg`, `--status-*-bg` | rouge, ambre, vert, gris | États |

## Règles

- Poppins 300 pour les titres, 400 pour le texte, 600 pour les actions.
- Boutons en pilule, panneaux à coins de 8 px.
- Un état, c'est toujours une couleur, une icône **et** un mot.
- Effet de verre réservé à l'en-tête et au fond des dialogues ; les données
  restent sur fond opaque. Transparence, mouvement et contraste suivent les
  réglages du système.
- La règle des 90 jours est l'élément signature : un repère par échéance.
- Signe : un écu partagé, moitié pleine et moitié en contour, pour la clé en
  service et celle qui la remplacera. Ni cadenas, ni clé.
