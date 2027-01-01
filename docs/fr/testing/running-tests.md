---
title: "Lancer les tests"
description: "Lancer, déboguer et relancer les tests Go, Python et Perl depuis le code ou la vue Tests."
---

# Lancer les tests

Au-dessus de chaque test ouvert dans l'éditeur : **Lancer**, **Déboguer**, **Couverture**, puis le dernier résultat (cliquer pour sa sortie). Un échec affiche sa sortie aussitôt.
Les fichiers modifiés sont enregistrés avant chaque lancement.

**Relancer les tests en échec** : bouton de la vue Tests, ou Ctrl+Maj+F10. Si on arrête la relance, les tests qu'elle n'a pas atteints restent en échec.

Triskell emploie `go test`, pytest (celui du projet) et `prove`. **Ctrl+F10** lance le test sous le curseur.

En Python, les fichiers de test sont ceux que désigne `python_files` dans la configuration de pytest (`pytest.toml`, `pytest.ini`, `pyproject.toml` avec `[tool.pytest]` ou `[tool.pytest.ini_options]`, `tox.ini`, `setup.cfg`) ; sans ce réglage, `test_*.py` et `*_test.py`.

## La liste des tests Python

pytest établit la liste : il importe donc les tests, et le Python du projet doit avoir leurs dépendances. Triskell ne les installe pas et ne lit pas `requirements.txt`.
S'il n'y arrive pas, la vue Tests affiche la cause et le Python employé, puis les tests lus dans le source.

Avec une [commande de test](custom-commands.md) pour Python, pytest n'est pas lancé pour la liste : elle est toujours lue dans le source.

Dans une liste lue dans le source :

- un test paramétré tient sur une ligne, qui lance tous ses cas et réunit leurs résultats ;
- les tests hérités, créés à l'exécution ou aux noms inhabituels (`python_functions`, `python_classes`) n'apparaissent pas.

## Voir aussi

- [Commandes de test personnalisées](custom-commands.md) : passer par un conteneur ou un script d'équipe.
- [Couverture des tests](coverage.md).
- [Base de données des tests](../tools/database.md) : suivre les tables PostgreSQL pendant qu'un test tourne.
