---
title: "Base de données des tests"
description: "Suivre les tables et les données d'une base PostgreSQL pendant que les tests tournent."
---

# Base de données des tests

L'onglet **SQL** du panneau du bas (ou **Navigation > Base de données**) montre les tables et le contenu d'une base PostgreSQL lancée dans Docker, sur le poste ou sur le serveur du dossier distant. Il se relit toutes les 2 secondes : on voit les données changer pendant un test, ou à un point d'arrêt.

- **Conteneur** : celui du dossier ouvert est choisi tout seul dès qu'il démarre, s'il vient de son `docker compose` ou si son nom contient celui du dossier (`postgres_blog`, `blog-db-1`). Les autres se choisissent dans la liste, comme en cas de doute. Triskell emploie le `psql` du conteneur et ses variables `POSTGRES_USER` et `POSTGRES_PASSWORD` : aucun port ni mot de passe à donner.
- **Contenu** : 200 lignes par page, tri par clic sur un en-tête, valeur entière (JSON mis en forme) par clic sur une case.
- **Filtres** : clic droit sur une case, puis **Seulement cette valeur** ou **Tout sauf cette valeur**. Les filtres s'ajoutent ; un clic sur l'un d'eux, au-dessus des lignes, le retire.
- **Structure** : types des colonnes, valeurs par défaut, clés, contraintes, index et commentaires de la table.
- **Ligne liée** : sur une clé étrangère, la flèche qui apparaît au survol, ou le clic droit, ouvre la ligne désignée dans l'autre table. La flèche en haut à gauche ramène à la précédente.
- **Lecture seule** : pour modifier la base, le bouton terminal ouvre `psql`.
- **Transactions** : ce qu'un test écrit dans une transaction n'est visible qu'après son `COMMIT`. La vue signale les transactions en cours, et les tables verrouillées.
- Si la relecture gêne un test sensible aux verrous, décochez **Suivre** ou changez d'onglet.

## Voir ce qu'un test change

Les lignes ajoutées et les cases modifiées sont surlignées ; l'ancienne valeur s'affiche au survol. La liste des tables indique combien de lignes chacune a gagnées ou perdues.

Le point de départ est la première lecture de la table, puis le lancement de chaque test si l'onglet **SQL** est affiché. Le bouton punaise en choisit un nouveau.

- Sans clé primaire, une ligne modifiée compte comme une supprimée et une ajoutée.
- Dans une table de plus de 200 lignes, seules les cases modifiées de la page affichée sont signalées.
- Au-delà de 10 000 lignes, une table n'est plus comptée.

## Écrire une requête

- La saisie accepte plusieurs lignes et propose les tables, leurs colonnes et les mots-clés. **Ctrl+Entrée** lance la requête : une à la fois, 1 000 lignes et 10 secondes au plus.
- **Flèche haut** sur la première ligne rappelle la requête précédente, **Flèche bas** sur la dernière revient à la suivante. Le bouton horloge les montre toutes : les 100 dernières de chaque dossier sont gardées.
- Dans un fichier `.sql`, **Lancer**, au-dessus de chaque requête, ou **Ctrl+Entrée** lance celle sous le curseur, ou le texte sélectionné, sur la base choisie dans l'onglet **SQL**. Elle reste en lecture seule : un `insert` est refusé.

## Copier ou exporter

Le bouton à droite des lignes copie le résultat en CSV ou en JSON, ou l'ouvre dans l'éditeur pour l'enregistrer. Toutes les lignes sont prises, pas seulement la page affichée, jusqu'à 100 000. En CSV, `NULL` donne une case vide et un texte vide donne `""`.

## Base hors conteneur

Pour une base hors conteneur, ou un conteneur où l'utilisateur n'est pas celui de `POSTGRES_USER`, donnez la commande `psql` dans les réglages, globaux ou du projet :

```json
"databases": {
  "Locale": "psql -h localhost -p 5432 -U moi",
  "Caisse": "podman exec -i caisse-db psql -U app"
}
```

- Triskell ajoute lui-même la base et ses options, et garde la vue en lecture seule. Une adresse `postgresql://…` n'est pas acceptée : employez `-h`, `-p` et `-U`.
- Le mot de passe se met dans `~/.pgpass`, jamais dans les réglages.
- La commande est lancée sans shell. Pour un argument avec des espaces, écrivez une liste : `["psql", "-h", "…"]`.
