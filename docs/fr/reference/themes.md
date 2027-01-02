---
title: "Thèmes"
description: "Choisir un thème, le personnaliser et le partager avec l'équipe."
---

# Thèmes

**Affichage > Choisir un thème…** propose les thèmes intégrés et les vôtres, avec un aperçu.

## Créer son thème

**Affichage > Personnaliser le thème…** ouvre l'éditeur de thème à droite de la fenêtre. Il part du thème affiché.

- **Choisir une couleur** : cliquer sur sa pastille, ou écrire son code (`#4fb3a5`). Tout Triskell la prend aussitôt ; rien n'est écrit avant **Enregistrer**, et **Annuler** rend le thème d'avant.
- **Reprendre les couleurs de** : repartir d'un autre thème.
- **Triangle d'avertissement** : cette couleur se lit mal sur un des fonds ; passer la souris dessus dit lequel.
- **Modifier un de ses thèmes** : le choisir, puis **Personnaliser le thème…**. Les boutons du bas permettent aussi de le dupliquer ou de le supprimer.

## Écrire un thème à la main

Les thèmes sont dans la clé `themes` des réglages. Un thème peut n'indiquer que ce qu'il change. Placé dans les réglages du projet, il est partagé avec l'équipe :

```json
{
  "theme": "equipe",
  "themes": {
    "equipe": { "label": "Équipe", "extends": "nord", "colors": { "accent": "#ff9d5c" }, "syntax": { "keyword": "#ff9d5c" } }
  }
}
```

## Thèmes intégrés et clés

Thèmes intégrés : `dark`, `light`, `seti`, `one-dark`, `dracula`, `nord`, `monokai`, `gruvbox`, `black-blue`, `solarized-dark`, `solarized-light`, `github-light`, `contraste`.

Clés de `colors` : `bg`, `side`, `panel`, `line`, `text`, `muted`, `accent`, `accentText`, `hover`, `selection`, `error`, `warning`, `ok`.

Clés de `syntax` : `comment`, `keyword`, `string`, `number`, `type`, `variable`, `operator`.
