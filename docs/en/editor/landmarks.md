---
title: "Find your way in the code"
description: "File outline, path above the code, bookmarks, TODO list and hints in the code."
---

# Find your way in the code

The **Landmarks** view in the left bar brings together the file outline, your bookmarks and the project's TODOs. Each part can be folded.

## File outline

The outline shows the functions, types and classes of the displayed file as a tree, and highlights where the cursor is. It exists for Go, Python, Perl and Markdown headings.
It comes from the language server, or from the text alone until the server is ready.

Above the code, a bar shows the path of the file, then the class and function of the cursor. Clicking the path shows the file in the explorer, clicking a name goes to it. The **Path in the code** command (Ctrl+Shift+P) hides this bar.

## Bookmarks

**Ctrl+F9**, or a right click in the code, marks or unmarks the line of the cursor. **Ctrl+F11** and **Ctrl+Shift+F11** go to the next and previous bookmark, from file to file.

- A bookmark follows its line while you type, and its file when it is renamed in the explorer.
- It comes back when the folder is opened again. If the file changed in the meantime, Triskell looks for the same text as close as possible; failing that, it keeps the line number.
- Bookmarks stay on your machine: they are not written in the project.

## TODO and FIXME

The list shows the words `TODO` and `FIXME`, in capitals, across the project, including in unsaved text. Dependencies and files ignored by Git are left out. It is updated on save.

## Hints in the code

**View › Hints in the code** writes the parameter names of a call and the inferred types in grey, inside the code. This text is not in the file. It is hidden at first, and your choice is kept.

They exist in Python, and in Go with gopls. The kinds of hints are chosen in the [settings](../reference/settings.md#language-servers): `gopls.hints`, and `basedpyright.analysis.inlayHints`.
