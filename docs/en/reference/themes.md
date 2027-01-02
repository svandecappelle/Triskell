---
title: "Themes"
description: "Choose a theme, customize it and share it with the team."
---

# Themes

**View > Choose a theme** offers the built-in themes and your own, with a preview.

## Create your own theme

**View > Customize the theme** opens the theme editor on the right of the window. It starts from the theme on screen.

- **Choose a color**: click its swatch, or type its code (`#4fb3a5`). All of Triskell takes it at once; nothing is written until you **Save**, and **Cancel** brings the previous theme back.
- **Take the colors of**: start again from another theme.
- **Warning triangle**: this color is hard to read on one of the backgrounds; hover over it to see which.
- **Edit one of your themes**: choose it, then **Customize the theme**. The buttons at the bottom also duplicate or delete it.

## Write a theme by hand

Themes live under the `themes` key of the settings. A theme can state only what it changes. Placed in the project settings, it is shared with the team:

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
