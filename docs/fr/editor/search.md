---
title: "Rechercher"
description: "Aller à un symbole du projet, chercher un texte et le remplacer dans tous les fichiers."
---

# Rechercher

## Aller à un symbole

**Ctrl+T** cherche une fonction, un type, une classe, une constante ou un paquet par son nom (`readall`), quelques lettres (`sh` pour `ServeurHttp`) ou avec son conteneur (`Calc.add`, `Calc::add`).
La liste vient du texte des fichiers, y compris non enregistré : aucun serveur de langage n'est nécessaire. Les dépendances (`vendor`, `site-packages`, `local/lib/perl5`) et les fichiers ignorés par Git sont écartés.

## Rechercher et remplacer

**Ctrl+Maj+F** cherche dans le projet, **Ctrl+Maj+H** remplace.

- **Fichiers** : motifs séparés par des virgules, `!` pour exclure (`*.go, !*_test.go, src/`). Les fichiers ignorés par Git sont écartés, sauf si la case est cochée.
- **Remplacer** : l'aperçu montre chaque changement, à appliquer ou à écarter un par un. En expression régulière : `$1`, `$<nom>`, `$&`, `\n`, `\t`.
- Un fichier avec du texte non enregistré est modifié dans l'éditeur seulement. Un fichier changé depuis la recherche n'est pas touché.
- **Annuler le dernier** rétablit les fichiers, tant que le dossier reste ouvert.
