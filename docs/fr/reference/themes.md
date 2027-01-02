---
title: "Thèmes"
description: "Choisir un thème, le personnaliser et le partager avec l'équipe."
---

# Thèmes

**Affichage > Choisir un thème…** propose les thèmes intégrés avec un aperçu ; **Personnaliser le thème…** copie le thème affiché dans vos réglages.
Un thème peut aussi n'indiquer que ce qu'il change. Placé dans les réglages du projet, il est partagé avec l'équipe :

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
