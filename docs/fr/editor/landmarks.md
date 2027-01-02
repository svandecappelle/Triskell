---
title: "Se repérer dans le code"
description: "Plan du fichier, chemin au-dessus du code, marque-pages, liste des TODO et indications dans le code."
---

# Se repérer dans le code

La vue **Repères** de la barre de gauche réunit le plan du fichier, vos marque-pages et les TODO du projet. Chaque partie se replie.

## Plan du fichier

Le plan montre les fonctions, les types et les classes du fichier affiché, en arbre, et met en avant l'endroit où se trouve le curseur. Il existe pour Go, Python, Perl et les titres Markdown.
Il vient du serveur de langage, ou du seul texte tant que le serveur n'est pas prêt.

Au-dessus du code, une barre montre le chemin du fichier puis la classe et la fonction du curseur. Un clic sur le chemin montre le fichier dans l'explorateur, un clic sur un nom y va. La commande **Chemin dans le code** (Ctrl+Maj+P) masque cette barre.

## Marque-pages

**Ctrl+F9**, ou le clic droit dans le code, marque la ligne du curseur ou la démarque. **Ctrl+F11** et **Ctrl+Maj+F11** vont au marque-page suivant et précédent, d'un fichier à l'autre.

- Un marque-page suit sa ligne pendant que vous écrivez, et son fichier s'il est renommé dans l'explorateur.
- Il revient à la réouverture du dossier. Si le fichier a changé entre-temps, Triskell cherche le même texte au plus près ; à défaut, il garde le numéro de ligne.
- Les marque-pages restent sur votre poste : ils ne sont pas écrits dans le projet.

## TODO et FIXME

La liste montre les mots `TODO` et `FIXME`, en majuscules, de tout le projet, y compris dans le texte non enregistré. Les dépendances et les fichiers ignorés par Git sont écartés. Elle se met à jour à l'enregistrement.

## Indications dans le code

**Affichage › Indications dans le code** écrit en gris, dans le code, le nom des paramètres d'un appel et les types déduits. Ce texte n'est pas dans le fichier. Il est masqué au départ, et votre choix est gardé.

Elles existent en Python, et en Go avec gopls. Les sortes d'indications se choisissent dans les [réglages](../reference/settings.md#serveurs-de-langage) : `gopls.hints`, et `basedpyright.analysis.inlayHints`.
