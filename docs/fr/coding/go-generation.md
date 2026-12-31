---
title: "Générer du Go"
description: "Créer le squelette de test d'une fonction ou les méthodes manquantes d'une interface."
---

# Générer du Go

Au clic droit, avec **Ctrl+.** sur la ligne de la déclaration, dans le menu Exécution ou dans la palette. Avec ou sans gopls.

- **Générer un test de la fonction** : une table de cas à remplir, dans le `_test.go` du fichier. Les tests suivent l'usage du paquet (`package p` ou `package p_test`) ; ce qui est privé va dans `_internal_test.go` si l'usage est `p_test`. Un test qui existe déjà est ouvert, jamais réécrit.
- **Implémenter une interface** : placez le curseur sur un type, choisissez l'interface, et les méthodes manquantes sont ajoutées après les siennes, avec les imports. Sont proposées celles du projet, des paquets importés par le fichier et des paquets courants (`io`, `net/http`, `sort`…). Pour une autre, importez d'abord son paquet.
- Sur l'erreur « does not implement », **Ctrl+.** ajoute directement les méthodes.

Un nouveau fichier de test est écrit sur le disque ; un fichier existant est modifié dans l'éditeur, à vous de l'enregistrer.
