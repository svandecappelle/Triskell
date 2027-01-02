---
title: "Themes"
description: "Choose a theme, customize it and share it with the team."
---

# Themes

**View > Choose a theme** offers the built-in themes with a preview; **Customize the theme** copies the theme on screen into your settings.
A theme can also state only what it changes. Placed in the project settings, it is shared with the team:

```json
{
  "theme": "team",
  "themes": {
    "team": { "label": "Team", "extends": "nord", "colors": { "accent": "#ff9d5c" }, "syntax": { "keyword": "#ff9d5c" } }
  }
}
```

## Built-in themes and keys

Built-in themes: `dark`, `light`, `seti`, `one-dark`, `dracula`, `nord`, `monokai`, `gruvbox`, `black-blue`, `solarized-dark`, `solarized-light`, `github-light`, `contraste` (high contrast).

Keys of `colors`: `bg`, `side`, `panel`, `line`, `text`, `muted`, `accent`, `accentText`, `hover`, `selection`, `error`, `warning`, `ok`.

Keys of `syntax`: `comment`, `keyword`, `string`, `number`, `type`, `variable`, `operator`.
