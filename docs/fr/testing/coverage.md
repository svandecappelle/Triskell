---
title: "Couverture des tests"
description: "Voir dans l'éditeur les lignes lancées par les tests, en Go, Python et Perl."
---

# Couverture des tests

Vue **Tests**, bouton « avec la couverture » : pour tout le projet, un fichier ou un seul test. Rien à installer dans le projet.

- **Dans l'éditeur**, le numéro de ligne est vert si la ligne a été lancée, rouge si elle ne l'a jamais été, orange si elle l'a été en partie (Go). Une ligne modifiée perd sa marque.
- **Go** : profil de `go test`. Chaque paquet est mesuré par ses propres tests, comme `go test -cover`.
- **Python** : compte comme coverage.py (lignes, `# pragma: no cover`), mais sans lire `.coveragerc`. Pendant une mesure, pytest-cov est mis en pause.
- **Perl** : lignes lancées dans les tests et leurs `fork` ; la mesure ralentit les tests.
- Les programmes lancés par un test dans un autre processus ne sont pas mesurés. Les fichiers de test sont écartés du calcul.
