---
title: "Git"
description: "Valider, comparer, changer de branche, synchroniser et résoudre les conflits sans quitter Triskell."
---

# Git

Triskell ne force jamais un envoi (`push --force`).

## Modifications et commits

- **Valider** : fichier par fichier, bloc par bloc ou ligne par ligne, corriger ou annuler le dernier commit.
- **Blocs et lignes** : la barre au-dessus d'une comparaison indexe, désindexe ou annule le bloc du curseur, ou seulement les lignes choisies. Des lignes supprimées se choisissent du côté gauche. Ctrl+F8 indexe ou désindexe au clavier.
- **Plusieurs fichiers** : Ctrl+clic en ajoute un, Maj+clic prend tous ceux jusqu'à lui ; au clavier, Espace et Maj+Espace. Les boutons d'une ligne et le clic droit agissent alors sur tous.
- **Fichier suivant** : Ctrl+F7 et Ctrl+Maj+F7 passent d'un fichier modifié à l'autre, à son premier bloc. L'onglet ouvert ainsi se ferme quand on le quitte.
- **Modifier dans la comparaison** : le côté droit d'un fichier non indexé est le fichier lui-même. Git ne voit que ce qui est enregistré : la barre propose d'abord d'enregistrer.
- **Fichiers modifiés** : en liste ou en arbre (bouton de la section), avec les lignes ajoutées et supprimées. Un dossier de l'arbre s'indexe ou s'annule d'un coup. Les boutons d'une ligne restent visibles une fois qu'elle est choisie.
- **Dans l'explorateur** : lettre et couleur de chaque fichier modifié (`M`, `A`, `?` non suivi, `U` conflit), point sur les dossiers qui en contiennent, fichiers et dossiers ignorés en gris. Clic droit > **Voir les modifications** ouvre la comparaison.

## Historique et comparaisons

- **Historique** : graphe des branches, détail d'un commit au clic, report et annulation au clic droit, historique d'un seul fichier.
  - **Chercher** : le champ en tête de l'historique trouve un texte du message, un auteur (nom ou adresse) ou le début d'un identifiant. Il cherche dans la branche actuelle, ou dans toutes si elles sont affichées ; un identifiant est trouvé partout.
- **Comparer** deux branches ou deux commits : bouton sur une branche, clic droit sur un commit, bouton de l'historique ou palette. La section « Comparaison » liste les fichiers différents et les commits propres à chaque côté, et suit les branches quand elles avancent. **Seulement ce qu'apporte…** laisse de côté ce que l'autre branche a changé depuis leur séparation.

## Branches et synchronisation

- **Branches** : créer, renommer, supprimer, fusionner, suivre une branche distante. Double-clic ou Entrée pour changer de branche. **Remises** : mettre de côté et reprendre.
- **Synchroniser ↓2 ↑3** : récupère, puis envoie. Les nombres datent de la dernière vérification du dépôt distant. Une branche qui n'y est pas encore a **Publier la branche** à la place.
- **Modifications en cours qui gênent** : pour changer de branche ou récupérer, Triskell propose de les remiser, puis de les reprendre. Ce qui ne peut pas l'être reste dans les remises.
- **Envoi refusé, car le dépôt distant a avancé** : Triskell propose de fusionner ou de rebaser, puis d'envoyer.

## Conflits

Cliquer sur un fichier en conflit l'ouvre en trois volets, la version actuelle à gauche, le résultat au centre, la version entrante à droite.

- Pour chaque conflit : garder la gauche, la droite ou les deux, avec les flèches de la marge ou la barre du haut. Le résultat se retouche aussi à la main et Ctrl+Z annule. Alt+F5 va au conflit suivant.
- « Marquer comme résolu » enregistre et indexe le fichier ; il reste ensuite à continuer ou à abandonner l'opération.
- Pendant un rebasage, la gauche est la branche d'arrivée et la droite votre commit : les titres le rappellent.
- Fichier binaire, ou supprimé d'un côté : garder une version entière avec les flèches de la liste.

## Dans l'éditeur

Lignes ajoutées, modifiées et supprimées dans la marge (cliquer pour comparer, Alt+F5 pour la suivante), auteur de la ligne courante. Au clic droit dans le code, ou dans la palette :

- **Comparer avec la version précédente** : vos modifications en cours, enregistrées ou non, face au dernier commit ; sans modification, ce que le dernier commit du fichier a changé. Les flèches au-dessus passent d'une version à l'autre, renommages compris.
- **Historique du fichier** : ses commits, dans la vue Git.
- **Afficher ou masquer l'auteur de chaque ligne** : colonne à part, à gauche des numéros de ligne, gardée d'un lancement à l'autre. Cliquer sur un nom montre son commit ; cliquer sur l'identifiant ouvre aussi ce qu'il a changé dans le fichier.
