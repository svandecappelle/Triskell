---
title: "Files and tabs"
description: "Create a file, find recent ones, split the editor, choose a file's language and encoding, and restore your session."
---

# Files and tabs

## New file

**Ctrl+N**, a double-click in the empty part of the tab bar, or the explorer immediately opens a "New file" tab to write in. The name is only asked for when you save (Ctrl+S): a path in the project, whose missing folders are created. An existing file is never overwritten.

Until then, the text is kept in the session, outside the project, and comes back after closing or a crash. Running a task or a test only saves files that already have a name. Colors, completion and errors depend on the file extension, so they arrive after saving.

## Recent folders and files

**File** menu, "Recent folders" and "Recent files", including those on SSH servers. A file from another folder opens that folder first; unsaved text from the previous one is kept with its session.

## Split editor

- **Ctrl+`\`** (or Ctrl+`*`) shows the file on both sides; Ctrl+1 and Ctrl+2 move from one side to the other.
- Right-click in the code > **Show in the explorer**: finds the file in the tree, even if the side bar is hidden or its folders are collapsed. Also in the command palette.
- Drag a tab from one side to the other, or onto the right half of the editor to split it. Right-clicking a tab or a file also offers to open it on the other side.
- A file open on both sides is still one file: text, undo and saving are shared. A side with no tab closes.
- Right-clicking a tab also offers to close all tabs, all but this one, those to the left or those to the right, on the same side of the editor. If there is unsaved text, a single question covers them all; **Cancel** closes none.

## Language of a file

Triskell guesses the language from the file name, or from its first line (`#!/usr/bin/perl`). To choose another one, click its name in the status bar, or use **Edit > File language**.

- Colors, completion and errors change immediately. In Go, Python and Perl, running, debugging and setting breakpoints follow this choice too.
- The choice applies to this file only and comes back with the folder's session. **Automatic detection** cancels it.

## Indentation and line endings

Triskell guesses the indentation from the file's text, with `tabSize` from the [settings](../reference/settings.md) as the default, and keeps its line endings. An [`.editorconfig`](https://editorconfig.org) file in the project takes precedence:

```ini
root = true

[*]
indent_style = space
indent_size = 4
end_of_line = lf

[*.{pl,pm}]
indent_size = 2
```

- Supported keys: `indent_style`, `indent_size`, `tab_width` and `end_of_line` (`lf` or `crlf`). Others, such as `charset` or `trim_trailing_whitespace`, are ignored.
- **Line endings**: opening a file changes nothing. Saving it converts all its lines if they differ from what is requested.
- **Go** keeps its tabs, like `gofmt`; only their width on screen follows.
- `.editorconfig` files in the folders above count too, up to the one with `root = true`. A change applies at once to open files, if it is made in an open folder.
- **Format** uses ruff, perltidy or gofmt, which have their own configuration.
- **Format selection** (Ctrl+K then Ctrl+F, or right-click) leaves the rest of the file as it is; without a selection, only the cursor's line counts. What belongs together is not split: touching a misplaced Go import sorts the neighboring imports, and ruff handles whole statements.

## File encoding

A file opens in UTF-8 or, if it is not valid UTF-8, in Windows-1252, which includes Latin-1 (ISO-8859-1). It is saved in the same encoding, and whatever you did not touch stays identical byte for byte. Search, replace, Git and Perl renaming follow.

- The status bar shows **Windows-1252** for such a file, and nothing for UTF-8.
- **Changing the encoding**: click that name, or use **Edit > File encoding…**. The file is saved at once in the chosen encoding.
- **Character missing from Windows-1252** (`→`, an emoji…): when saving, Triskell offers to switch the file to UTF-8, or to cancel.
- A file without any accent is the same in both encodings: Triskell treats it as UTF-8. In a Latin-1 project, choose Windows-1252 before typing its first accent.

## Restoring a session

When you reopen a folder, you get back its tabs, the cursor position, breakpoints and unsaved text, even after a crash.
If no folder is given at startup, the last trusted folder is reopened.
Sessions are stored in `~/.config/Triskell/sessions`, readable by you only.
