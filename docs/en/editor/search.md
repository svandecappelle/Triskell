---
title: "Search"
description: "Go to a symbol in the project, search for text and replace it across all files."
---

# Search

## Go to a symbol

**Ctrl+T** looks for a function, type, class, constant or package by its name (`readall`), a few letters (`sh` for `ServerHttp`) or with its container (`Calc.add`, `Calc::add`).
The list comes from the text of the files, including unsaved text: no language server is needed. Dependencies (`vendor`, `site-packages`, `local/lib/perl5`) and files ignored by Git are left out.

## Search and replace

**Ctrl+Shift+F** searches the project, **Ctrl+Shift+H** replaces.

- **Files**: patterns separated by commas, `!` to exclude (`*.go, !*_test.go, src/`). Files ignored by Git are left out, unless the box is ticked.
- **Replace**: the preview shows each change, to apply or dismiss one by one. With a regular expression: `$1`, `$<name>`, `$&`, `\n`, `\t`.
- A file with unsaved text is changed in the editor only. A file that changed since the search is left alone.
- **Undo the last one** restores the files, as long as the folder stays open.
