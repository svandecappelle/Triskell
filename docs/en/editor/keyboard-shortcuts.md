---
title: "Keyboard shortcuts"
description: "Triskell's default shortcuts: navigation, running, debugging, tests and text size."
---

# Keyboard shortcuts

For Neovim or Emacs shortcuts, see [Neovim and Emacs](neovim-emacs.md).

| Shortcut | Action |
|---|---|
| Ctrl+O / Ctrl+Shift+R | open a folder / a remote folder (SSH) |
| Ctrl+P / Ctrl+Shift+P | go to file / all commands |
| Ctrl+T / Ctrl+Shift+O | go to a symbol in the project / in the file |
| Ctrl+Shift+F / Ctrl+Shift+H | search / replace in the project |
| F12, Shift+F12, F2 | definition, references, rename |
| Ctrl+F12 | implementation (Python, and Go with gopls); the type is in the right-click menu |
| Shift+Alt+H | call hierarchy (Python, and Go with gopls): what calls the function, or what it calls |
| Ctrl+F9 | add or remove a [bookmark](landmarks.md) |
| Ctrl+F11 / Ctrl+Shift+F11 | next / previous bookmark |
| Shift+Alt+O / Ctrl+. | organize imports / quick fixes |
| Ctrl+F5 / F5 | run / debug the active file |
| Ctrl+Shift+B | run a project task |
| Ctrl+Shift+F10 | run failed tests again |
| Ctrl+Shift+T | new terminal |
| Ctrl+J | show or hide the bottom panel |
| Ctrl+Shift+I / Ctrl+K then Ctrl+F | format the file / the selection |
| Ctrl+N / Ctrl+S / Ctrl+Shift+S | new file / save / save all |
| Ctrl+`\`, Ctrl+1, Ctrl+2 | split the editor, go to the left side, to the right side |
| Alt+F5 / Shift+Alt+F5 | next / previous Git change or conflict |
| Ctrl+F7 / Ctrl+Shift+F7 | next / previous changed file |
| Ctrl+F8 | in a Git comparison, stage or unstage the selected lines, or else the block |
| Ctrl+, | global settings |
| Ctrl+Shift+M | Markdown preview |
| Ctrl+Enter | in a `.http` file, send the request under the cursor; in a `.hurl` file, run the calls up to it; in a `.sql` file or the **SQL** tab, run the query |
| Ctrl+F10 | run the test under the cursor |
| F9, F10, F11, Shift+F11 | breakpoint, step over, step into, step out |
| Ctrl+`+`, Ctrl+`-`, Ctrl+0, Ctrl+wheel | text size of the active area: editor, side bar (file tree) or bottom panel (terminal). The wheel acts on the area under the pointer |
| Click on a line number, or to its left | breakpoint (also: F9 or right-click in the code) |
| Shift+click or right-click to the left of the number | condition, Nth hit or message of the breakpoint |
