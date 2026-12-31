---
title: "Débogage"
description: "Déboguer un programme ou un test Go, Python ou Perl : points d'arrêt, pas à pas, configurations de lancement."
---

# Débogage

Triskell débogue Go avec Delve, Python avec debugpy, et Perl avec son propre débogueur, au-dessus de `perl -d`. Delve et debugpy s'installent depuis la vue [Outils de langage](../getting-started/first-launch.md).

## Lancer

**F5** débogue le fichier actif ; en Go, c'est tout son paquet. Les arguments du programme se donnent dans la vue **Débogage**, qui permet aussi de choisir une configuration de lancement.

Un test se débogue avec **Déboguer**, au-dessus de lui : voir [Lancer les tests](../testing/running-tests.md).

| Raccourci | Action |
|---|---|
| F5 | déboguer, ou continuer |
| Maj+F5 | arrêter le débogage |
| F9 | ajouter ou retirer un point d'arrêt |
| F10 | pas à pas principal |
| F11 / Maj+F11 | entrer dans la fonction / en sortir |

## Points d'arrêt

- Clic sur un numéro de ligne ou à sa gauche, F9, ou clic droit dans le code.
- **Maj+clic** à gauche du numéro : point d'arrêt conditionnel.
- Ils reviennent avec la session du dossier.

## À l'arrêt

La vue **Débogage** montre les **Variables**, les **Expressions surveillées**, la **Pile d'appels** et les **Points d'arrêt**. La **Console de débogage** est dans le panneau du bas.

L'onglet [SQL](../tools/database.md) permet de voir l'état d'une base PostgreSQL à un point d'arrêt.

## Configurations de lancement

Dans les [réglages](../reference/settings.md), globaux ou du projet :

```json
"launch": [
  { "name": "API", "language": "go", "program": "cmd/api", "args": ["--dev"], "env": { "PORT": "8080" } }
]
```

- `name`, `language` (`go`, `python` ou `perl`) et `program` sont nécessaires ; `args`, `cwd` et `env` sont facultatifs.
- Les chemins partent du dossier du projet ; `${workspace}` le désigne aussi.
- Sans `cwd`, le programme est lancé dans le dossier du projet ; en Go, dans celui de `program`, ou dans le dossier qui le contient si `program` est lui-même un dossier.

## Limites en Perl

- Les expressions s'évaluent dans la fonction en haut de la pile.
- Un point d'arrêt ajouté pendant l'exécution prend effet à l'arrêt suivant.
- L'entrée standard n'est pas lue en débogage.
- Sous Windows, pas de pause en cours d'exécution, seulement des points d'arrêt.
