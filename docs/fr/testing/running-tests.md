---
title: "Lancer les tests"
description: "Lancer, déboguer et relancer les tests Go, Python et Perl depuis le code ou la vue Tests."
---

# Lancer les tests

Au-dessus de chaque test ouvert dans l'éditeur : **Lancer**, **Déboguer**, **Couverture**, puis le dernier résultat (cliquer pour sa sortie). Un échec affiche sa sortie aussitôt.
Les fichiers modifiés sont enregistrés avant chaque lancement.

**Relancer les tests en échec** : bouton de la vue Tests, ou Ctrl+Maj+F10. Si on arrête la relance, les tests qu'elle n'a pas atteints restent en échec.

Triskell emploie `go test`, pytest (celui du projet) et `prove`. **Ctrl+F10** lance le test sous le curseur.

## Voir aussi

- [Commandes de test personnalisées](custom-commands.md) : passer par un conteneur ou un script d'équipe.
- [Couverture des tests](coverage.md).
- [Base de données des tests](../tools/database.md) : suivre les tables PostgreSQL pendant qu'un test tourne.
