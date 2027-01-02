---
title: "Raccourcis clavier"
description: "Les raccourcis par défaut de Triskell : navigation, exécution, débogage, tests et taille du texte."
---

# Raccourcis clavier

Pour les raccourcis Neovim ou Emacs, voir [Neovim et Emacs](neovim-emacs.md).

| Raccourci | Action |
|---|---|
| Ctrl+O / Ctrl+Maj+R | ouvrir un dossier / un dossier distant (SSH) |
| Ctrl+P / Ctrl+Maj+P | aller au fichier / toutes les commandes |
| Ctrl+T / Ctrl+Maj+O | aller à un symbole du projet / du fichier |
| Ctrl+Maj+F / Ctrl+Maj+H | rechercher / remplacer dans le projet |
| F12, Maj+F12, F2 | définition, références, renommer |
| Ctrl+F12 | implémentation (Python, et Go avec gopls) ; le type est au clic droit |
| Maj+Alt+H | hiérarchie des appels (Python, et Go avec gopls) : qui appelle la fonction, ou ce qu'elle appelle |
| Ctrl+F9 | ajouter ou retirer un [marque-page](landmarks.md) |
| Ctrl+F11 / Ctrl+Maj+F11 | marque-page suivant / précédent |
| Maj+Alt+O / Ctrl+. | organiser les imports / corrections rapides |
| Ctrl+F5 / F5 | exécuter / déboguer le fichier actif |
| Ctrl+Maj+B | lancer une tâche du projet |
| Ctrl+Maj+F10 | relancer les tests en échec |
| Ctrl+Maj+T | nouveau terminal |
| Ctrl+J | afficher ou masquer le panneau inférieur |
| Ctrl+Maj+I / Ctrl+K puis Ctrl+F | mettre en forme le fichier / la sélection |
| Ctrl+N / Ctrl+S / Ctrl+Maj+S | nouveau fichier / enregistrer / tout enregistrer |
| Ctrl+`\`, Ctrl+1, Ctrl+2 | partager l'éditeur, aller à gauche, à droite |
| Alt+F5 / Maj+Alt+F5 | modification Git ou conflit suivant / précédent |
| Ctrl+F7 / Ctrl+Maj+F7 | fichier modifié suivant / précédent |
| Ctrl+F8 | dans une comparaison Git, indexer ou désindexer les lignes choisies, sinon le bloc |
| Ctrl+, | réglages globaux |
| Ctrl+Maj+M | aperçu Markdown |
| Ctrl+Entrée | dans un fichier `.http`, envoyer la requête sous le curseur ; dans un fichier `.hurl`, lancer les appels jusqu'à lui ; dans un fichier `.sql` ou l'onglet **SQL**, lancer la requête |
| Ctrl+F10 | lancer le test sous le curseur |
| F9, F10, F11, Maj+F11 | point d'arrêt, pas à pas, entrer, sortir |
| Ctrl+`+`, Ctrl+`-`, Ctrl+0, Ctrl+molette | taille du texte de la zone active : éditeur, barre latérale (arbre des fichiers) ou panneau inférieur (terminal). La molette agit sur la zone survolée |
| Clic sur un numéro de ligne, ou à sa gauche | point d'arrêt (aussi : F9 ou clic droit dans le code) |
| Maj+clic ou clic droit à gauche du numéro | condition, N-ième passage ou message du point d'arrêt |
