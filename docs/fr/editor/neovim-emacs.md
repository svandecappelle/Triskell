---
title: "Neovim et Emacs"
description: "Utiliser les raccourcis de Neovim ou d'Emacs dans l'éditeur de Triskell."
---

# Neovim et Emacs

**Affichage > Raccourcis clavier** (ou le nom du mode dans la barre d'état) choisit entre les raccourcis par défaut, Neovim et Emacs. Le choix s'applique aussitôt et s'enregistre dans les réglages globaux (`"keymap": "default"`, `"neovim"` ou `"emacs"`).
Il vaut pour le texte des fichiers. Ailleurs (arbre, terminal, comparaisons), les raccourcis ne changent pas ; dans les listes, Ctrl+N, Ctrl+P et Ctrl+G fonctionnent aussi.

## Neovim

C'est une émulation de Vim ([monaco-vim](https://github.com/brijeshb42/monaco-vim)) : ni `init.lua`, ni greffons.

| Raccourci | Action |
|---|---|
| `:w` `:q` `:q!` `:wq` `:qa` `:e fichier` `:vs` `:only` `:bn` `:ls` | enregistrer, fermer l'onglet, ouvrir, partager, onglets |
| `gd` `grr` `gri` `grt` `grn` `gra` `K` `gO` | définition, références, implémentations, type, renommer, corrections, aide, symboles |
| `]d` `[d` / `]c` `[c` | problème / modification Git suivants et précédents |
| `gcc`, `gc` (visuel) / `gq` (visuel) / `"+y`, `"+p` | commenter / mettre en forme la sélection / presse-papiers du système |
| Ctrl+O, Ctrl+I / Ctrl+W puis `v` `h` `l` `w` `c` `o` | revenir, avancer, d'un fichier à l'autre / côtés de l'éditeur |

Seuls Ctrl+O et Ctrl+W sont repris à Triskell (et Ctrl+N, Ctrl+P en insertion, pour la complétion) : Ctrl+P et Ctrl+S gardent leur rôle.

## Emacs

Ce mode couvre l'essentiel ; `M-` est la touche Alt.

| Raccourci | Action |
|---|---|
| `C-x C-s` `C-x s` `C-x C-f` `C-x b` `C-x k` | enregistrer, tout enregistrer, aller au fichier, changer d'onglet, fermer |
| `C-x 2` ou `C-x 3`, `C-x o` `C-x 1` `C-x 0` | partager, changer de côté, garder celui-ci, le refermer |
| `C-SPC` `C-w` `M-w` `C-k` `C-y` `M-y` | marque, couper, copier, couper la fin de ligne, coller, texte précédent |
| `C-s` `C-r` `M-%` | rechercher (Entrée s'arrête, `C-g` revient au départ), remplacer |
| `M-.` `M-,` `M-?` `M-g g` `M-g n` `M-;` `M-/` | définition, retour, références, ligne, problème suivant, commenter, compléter |
| `C-M-\` | mettre en forme la sélection |
| `M-x` / `C-u 8` ou `M-8` / `C-g` | toutes les commandes / argument numérique / abandonner |

Ctrl+X y est un préfixe et Ctrl+V descend d'une page : pour couper et coller, `C-w` et `C-y`. Ctrl+C copie toujours.
