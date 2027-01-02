---
title: "Triskell"
description: "Go, Python et Perl dans un seul IDE de bureau, pour Linux et Windows."
---

# Triskell

![Logo de Triskell : trois spirales reliées, une pour Go, une pour Python, une pour Perl](../assets/logo.svg)

**Go, Python et Perl dans un seul IDE de bureau, pour Linux et Windows.**

Un service en Go, des scripts en Python, un socle en Perl que personne n'a réécrit : beaucoup de projets mêlent ces langages, et Perl est souvent le moins bien outillé des trois. Triskell leur donne la même place : complétion, navigation, renommage, tests et débogage, avec les mêmes raccourcis. D'où son nom et son logo, trois spirales reliées en un seul signe.

- **Prêt à l'emploi** : la complétion et la navigation sont intégrées pour les trois langages, sans greffon à choisir. Les outils facultatifs (gopls, ruff, Delve…) s'installent depuis l'application.
- **Du code au commit** : tests et couverture au-dessus du code, tâches du projet, historique Git et conflits en trois volets.
- **L'environnement autour du code** : journaux des conteneurs Docker ou Podman, et tables PostgreSQL qui se mettent à jour pendant qu'un test tourne.
- **À distance comme sur le poste** : ouvrez un dossier par SSH, et les outils, les tests et le débogueur tournent sur le serveur.
- **Rien dans votre dos** : le code d'un projet n'est pas exécuté sans votre accord, les mises à jour non plus ne s'installent pas seules, et le journal des erreurs reste sur votre poste.

Triskell est un logiciel libre, sous licence MIT, construit avec Electron et Monaco, l'éditeur de VS Code.

## Sommaire

### Démarrer

- [Installer Triskell](getting-started/installation.md) : installer Triskell sous Linux et Windows avec un paquet, ou le lancer depuis les sources.
- [Triskell sous Windows](getting-started/windows.md) : outils à installer, terminaux, chemins et particularités de Triskell sous Windows.
- [Triskell dans WSL](getting-started/wsl.md) : lancer ou installer Triskell dans WSL 2, avec la fenêtre affichée par WSLg.
- [Premier lancement](getting-started/first-launch.md) : faire confiance à un dossier, installer les outils de langage et savoir ce que Triskell offre pour Go, Python et Perl.
- [Mises à jour](getting-started/updates.md) : comment Triskell cherche, télécharge et installe ses nouvelles versions, et comment l'ajouter au menu des applications.

### Éditeur

- [Raccourcis clavier](editor/keyboard-shortcuts.md) : les raccourcis par défaut de Triskell : navigation, exécution, débogage, tests et taille du texte.
- [Neovim et Emacs](editor/neovim-emacs.md) : utiliser les raccourcis de Neovim ou d'Emacs dans l'éditeur de Triskell.
- [Fichiers et onglets](editor/files-and-tabs.md) : créer un fichier, retrouver les récents, partager l'éditeur, choisir le langage et l'encodage d'un fichier et reprendre sa session.
- [Rechercher](editor/search.md) : aller à un symbole du projet, chercher un texte et le remplacer dans tous les fichiers.
- [Se repérer dans le code](editor/landmarks.md) : plan du fichier, chemin au-dessus du code, marque-pages, liste des TODO et indications dans le code.
- [Plusieurs dossiers](editor/workspaces.md) : ouvrir plusieurs projets dans la même fenêtre, chacun avec ses outils, son dépôt Git et ses réglages.
- [Aperçu Markdown](editor/markdown-preview.md) : voir un fichier Markdown mis en forme à côté de son texte, pendant la frappe.

### Coder

- [Problèmes](coding/problems.md) : les erreurs et remarques du projet pour Go, Python et Perl, golangci-lint compris.
- [Générer du Go](coding/go-generation.md) : créer le squelette de test d'une fonction ou les méthodes manquantes d'une interface.
- [Tâches du projet](coding/tasks.md) : lancer make, un script ou un linter depuis Triskell, et ajouter ses propres tâches.
- [Débogage](coding/debugging.md) : déboguer un programme ou un test Go, Python ou Perl : points d'arrêt, pas à pas, configurations de lancement.
- [Git](coding/git.md) : valider, comparer, changer de branche, synchroniser et résoudre les conflits sans quitter Triskell.

### Tester

- [Lancer les tests](testing/running-tests.md) : lancer, déboguer et relancer les tests Go, Python et Perl depuis le code ou la vue Tests.
- [Commandes de test personnalisées](testing/custom-commands.md) : remplacer le lanceur de tests intégré par votre commande : conteneur, script d'équipe, débogage et couverture en Go.
- [Couverture des tests](testing/coverage.md) : voir dans l'éditeur les lignes lancées par les tests, en Go, Python et Perl.

### Outils

- [Requêtes HTTP](tools/http-requests.md) : écrire des appels HTTP dans un fichier .http et lire la réponse à côté.
- [Appels enchaînés avec Hurl](tools/hurl.md) : enchaîner des appels HTTP dans un fichier .hurl : valeurs reprises d'une réponse à l'autre et vérifications.
- [Base de données des tests](tools/database.md) : suivre les tables et les données d'une base PostgreSQL pendant que les tests tournent.
- [Conteneurs Docker et Podman](tools/containers.md) : journaux, terminal, redémarrage et ports des conteneurs, sur le poste ou sur le serveur.

### À distance

- [Dossier distant par SSH](remote/ssh.md) : ouvrir un dossier d'un serveur : fichiers, langages, tests et débogueur tournent sur place.
- [Configurer la connexion SSH](remote/ssh-setup.md) : créer une clé, nommer un serveur dans ~/.ssh/config et passer par un rebond, depuis Linux ou Windows.

### Référence

- [Réglages](reference/settings.md) : les fichiers de réglages globaux et du projet, et toutes leurs clés.
- [Thèmes](reference/themes.md) : choisir un thème, le personnaliser et le partager avec l'équipe.
- [Journal des erreurs et charge](reference/journal-and-load.md) : retrouver les erreurs affichées par Triskell et suivre le processeur et la mémoire qu'il utilise.
- [Limites connues](reference/limitations.md) : ce que Triskell ne sait pas encore faire, langage par langage et outil par outil.

### Contribuer

- [Développer Triskell](contributing/development.md) : compiler, tester et empaqueter Triskell, et s'y retrouver dans son code.
- [Publier une version](contributing/releasing.md) : construire et publier une version de Triskell avec GitHub Actions, ou la diffuser depuis un serveur interne.
