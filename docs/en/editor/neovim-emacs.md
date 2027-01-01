---
title: "Neovim and Emacs"
description: "Use Neovim or Emacs shortcuts in Triskell's editor."
---

# Neovim and Emacs

**View > Keyboard shortcuts**, or the name of the mode in the status bar, lets you choose between the default, Neovim and Emacs shortcuts. The choice applies immediately and is saved in the global settings (`"keymap": "default"`, `"neovim"` or `"emacs"`).
It applies to the text of files. Elsewhere (tree, terminal, comparisons), shortcuts do not change; in lists, Ctrl+N, Ctrl+P and Ctrl+G work too.

## Neovim

This is a Vim emulation ([monaco-vim](https://github.com/brijeshb42/monaco-vim)): no `init.lua`, no plugins.

| Shortcut | Action |
|---|---|
| `:w` `:q` `:q!` `:wq` `:qa` `:e file` `:vs` `:only` `:bn` `:ls` | save, close the tab, open, split, tabs |
| `gd` `grr` `gri` `grt` `grn` `gra` `K` `gO` | definition, references, implementations, type, rename, fixes, help, symbols |
| `]d` `[d` / `]c` `[c` | next and previous problem / Git change |
| `gcc`, `gc` (visual) / `gq` (visual) / `"+y`, `"+p` | comment / format the selection / system clipboard |
| Ctrl+O, Ctrl+I / Ctrl+W then `v` `h` `l` `w` `c` `o` | go back, go forward, across files / sides of the editor |

Only Ctrl+O and Ctrl+W are taken over from Triskell (and Ctrl+N, Ctrl+P in insert mode, for completion): Ctrl+P and Ctrl+S keep their role.

## Emacs

This mode covers the essentials; `M-` is the Alt key.

| Shortcut | Action |
|---|---|
| `C-x C-s` `C-x s` `C-x C-f` `C-x b` `C-x k` | save, save all, go to file, switch tab, close |
| `C-x 2` or `C-x 3`, `C-x o` `C-x 1` `C-x 0` | split, switch sides, keep this one, close it |
| `C-SPC` `C-w` `M-w` `C-k` `C-y` `M-y` | mark, cut, copy, cut to the end of the line, paste, previous text |
| `C-s` `C-r` `M-%` | search (Enter stops, `C-g` returns to the start), replace |
| `M-.` `M-,` `M-?` `M-g g` `M-g n` `M-;` `M-/` | definition, back, references, line, next problem, comment, complete |
| `C-M-\` | format the selection |
| `M-x` / `C-u 8` or `M-8` / `C-g` | all commands / numeric argument / cancel |

In this mode Ctrl+X is a prefix and Ctrl+V moves down one page: to cut and paste, use `C-w` and `C-y`. Ctrl+C still copies.
