---
title: "Plusieurs dossiers"
description: "Ouvrir plusieurs projets dans la même fenêtre, chacun avec ses outils, son dépôt Git et ses réglages."
---

# Plusieurs dossiers

**Fichier > Ajouter un dossier à l'espace de travail** (ou l'icône de l'explorateur) ouvre un projet de plus à côté du premier, sans rien fermer. Le clic droit sur un dossier ajouté permet de le retirer : ses fichiers restent sur le disque.

- Explorateur, édition, recherche et remplacement, Ctrl+P et Ctrl+T couvrent tous les dossiers ; les chemins commencent alors par le nom du dossier.
- **Git** : la vue a une partie par dépôt, avec sa branche, son message de commit et ses boutons. Marge, blame et historique suivent le fichier affiché ; la barre d'état et les commandes de la palette agissent sur son dépôt. Deux dossiers d'un même dépôt partagent la même partie.
- **Chaque projet garde ses outils** : serveurs de langage, `.venv`, tests, tâches, configurations de lancement et `.triskell/settings.json`. Exécution, débogage, nouveau terminal, outils de langage et « Réglages du projet » concernent le projet du fichier affiché ; les listes de tests, de tâches et de lancements réunissent tous les projets.
- Les serveurs de langage d'un dossier ajouté démarrent à l'ouverture d'un premier fichier de ce langage : ses problèmes apparaissent à ce moment-là. La barre d'état montre ceux du projet affiché.
- « Tout lancer » passe les projets l'un après l'autre. Renommer un symbole ne change que les fichiers de son projet.
- Le premier est le dossier **principal** : son thème, ses raccourcis et sa taille de texte valent pour toute la fenêtre.
- L'ensemble revient en rouvrant le dossier principal, au lancement ou depuis les dossiers récents. Un dossier disparu reste affiché « introuvable ».
- Tous doivent être sur le poste, ou sur le même serveur SSH. Un dossier ne peut pas en contenir un autre.
- La confiance est demandée pour chaque dossier. Pour revenir sur un refus, retirez-le puis ajoutez-le à nouveau.
