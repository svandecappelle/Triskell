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
- **Maj+clic** ou clic droit à gauche du numéro : choisir quand s'arrêter.
- Ils reviennent avec la session du dossier.

| Choix | Effet | Exemple |
|---|---|---|
| **S'arrêter si…** | seulement quand la condition est vraie | `total > 100` |
| **S'arrêter au N-ième passage…** | `3` : le troisième seulement ; `>=3` : dès le troisième ; `%3` : un sur trois | `%100` |
| **Écrire un message, sans s'arrêter…** | écrit dans la **Console de débogage** ; chaque expression entre accolades est remplacée par sa valeur | `i vaut {i}` |

Ces choix se combinent : avec une condition, seuls comptent les passages où elle est vraie. Dans la marge, un losange signale une condition ou un nombre de passages, un triangle un message.

## Exceptions

En bas de la vue **Débogage**, cochez les exceptions sur lesquelles s'arrêter. Le choix se fait par langage, prend effet aussitôt et revient avec la session du dossier.

| Langage | Choix | Au départ |
|---|---|---|
| Go | panic non rattrapé, erreur fatale | les deux |
| Python | toutes, celles que votre code ne rattrape pas, celles qui arrêtent le programme | celles qui arrêtent le programme |
| Perl | toutes, même rattrapées par `eval`, ou celles qui arrêtent le programme | celles qui arrêtent le programme |

- En Go, ces choix demandent Delve 1.26 ou plus récent ; avant, il s'arrête toujours sur les deux.
- En Python, avec **Toutes** et **Celles qui arrêtent le programme**, l'erreur finale arrête deux fois.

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
- Un point d'arrêt ajouté pendant l'exécution prend effet à l'arrêt suivant ; le choix des exceptions aussi.
- Un programme qui installe son propre `$SIG{__DIE__}` ne s'arrête plus sur les exceptions.
- L'entrée standard n'est pas lue en débogage.
- Sous Windows, pas de pause en cours d'exécution, seulement des points d'arrêt.
