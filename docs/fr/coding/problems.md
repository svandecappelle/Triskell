---
title: "Problèmes"
description: "Les erreurs et remarques du projet pour Go, Python et Perl, golangci-lint compris."
---

# Problèmes

Le panneau **Problèmes** montre pour Go les erreurs de tout le projet, fichiers fermés compris, à l'ouverture du dossier puis après chaque enregistrement ou changement sur le disque.
Python et Perl ne sont vérifiés que dans les fichiers ouverts. Pour tout le projet en Python, au prix d'une analyse plus lourde : `"lsp": { "basedpyright": { "analysis": { "diagnosticMode": "workspace" } } }`.

Triskell ne télécharge aucune dépendance Go de lui-même. S'il en manque, il propose de les télécharger ; la commande est aussi dans la palette, « Go : télécharger les dépendances ». Elle lance `go mod download` dans un terminal, avec votre `GOPROXY` : un proxy d'entreprise peut demander le VPN.

Si `go` est introuvable, Triskell l'indique ; donnez son chemin avec `"tools": { "go": "/chemin/vers/go" }`.

## golangci-lint

S'il est installé (version 2.1 au moins), ses remarques s'ajoutent à **Problèmes**, avec la configuration du projet (`.golangci.yml`). Il vérifie tous les modules à l'ouverture, puis après chaque enregistrement, avec une priorité basse. Par SSH, c'est celui du serveur qui travaille.

- Pendant l'analyse, son icône tourne dans la barre d'état ; ensuite, la bulle donne l'heure et la durée.
- **Ctrl+.** sur une remarque propose la correction du linter quand il en a une. Rien n'est modifié sans vous, même avec `fix: true` dans la configuration.
- Tant que le projet ne compile pas, golangci-lint ne dit rien d'autre : les remarques précédentes restent affichées.
- « golangci-lint : trop ancien pour votre version de Go » : il doit être compilé avec un Go au moins aussi récent que celui du projet. Mettez-le à jour, ou installez-le depuis la vue **Outils de langage**.
- Autres options : `"lsp": { "golangci-lint": { "args": ["--config=ci/golangci.yml"] } }`. Pour l'arrêter : `"lsp": { "golangci-lint": false }`.
