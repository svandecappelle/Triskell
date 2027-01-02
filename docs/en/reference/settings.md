---
title: "Settings"
description: "The global and project settings files, and all their keys."
---

# Settings

Two files, with the same keys:

- **global**, for all projects: `~/.config/triskell/settings.json`, or `%APPDATA%\triskell\settings.json` on Windows (Ctrl+,);
- **project**, to share with the team in Git: `.triskell/settings.json`.

Project settings only count if you have [trusted](../getting-started/first-launch.md) its folder.

## Precedence

What the project redefines wins; the rest comes from the global settings. Objects (`tools`, `lsp`, `testCommands`, `themes`…) are merged key by key; lists (`launch`, `tasks`, `perlInclude`) are replaced as a whole. An empty `launch` or `tasks` list redefines nothing, and `null` cancels a global key of `testCommands`.

## Example

```json
{
  "formatOnSave": true,
  "perlInclude": ["lib", "local/lib/perl5"],
  "tools": { "python": "${workspace}/.venv/bin/python" },
  "launch": [
    { "name": "API", "language": "go", "program": "cmd/api", "args": ["--dev"], "env": { "PORT": "8080" } }
  ]
}
```

## All keys

| Key | Default | Purpose |
|---|---|---|
| `fontSize` | `14` | text size |
| `tabSize` | `4` | width of a tab; the project's [`.editorconfig`](../editor/files-and-tabs.md#indentation-and-line-endings) takes precedence |
| `language` | `"auto"` | [interface language](#interface-language): `auto`, `en` or `fr`; global settings only |
| `theme` | `"auto"` | `auto` (light or dark, like the system), a built-in theme or a key of `themes`: see [Themes](themes.md) |
| `themes` | `{}` | your themes |
| `keymap` | `"default"` | `default`, `neovim` or `emacs`: see [Neovim and Emacs](../editor/neovim-emacs.md) |
| `formatOnSave` | `false` | format when saving |
| `updates` | `true` | look for new versions; global settings only |
| `shell` | `""` | shell of your machine's terminals (`bash`, `pwsh`, or a path); empty, your account's, or PowerShell on Windows |
| `tools` | `{}` | paths of the tools |
| `lsp` | see below | settings passed to the language servers |
| `perlInclude` | `["lib", "local/lib/perl5"]` | Perl module folders |
| `launch` | `[]` | launch configurations: see [Debugging](../coding/debugging.md) |
| `tasks` | `[]` | your tasks: see [Project tasks](../coding/tasks.md) |
| `testCommands` | `{}` | test commands per language: see [Custom test commands](../testing/custom-commands.md) |
| `testTemplates` | `{}` | templates offered by the test command assistant |
| `httpVariables` | `{}` | variables of [HTTP requests](../tools/http-requests.md) |
| `containers` | `""` | [container](../tools/containers.md) program; empty, Docker, or Podman if only it is installed |
| `databases` | `{}` | `psql` commands of [databases outside a container](../tools/database.md) |

### Interface language

**View > Interface language…** writes this setting for you. In the file:

```json
{ "language": "en" }
```

`auto` chooses French if your system's language or regional formats are French, and English otherwise. The language is taken when Triskell starts: after a change, it offers to restart, and your tabs and unsaved text come back. The rest follows: messages from the SSH server, checks, generated Go code, dates and numbers.

Editor menus that come from Monaco, and messages from external tools (Git, pytest, basedpyright…), keep their own language.

### Tools

`tools` accepts `go`, `gopls`, `dlv`, `golangci-lint`, `python`, `ruff`, `debugpy`, `perl`, `prove`, `perltidy` and `perlcritic`. `~/` and `${workspace}` are understood there. On Windows, write paths with `/` (`C:/project`), or `\\` in JSON.

Without a setting, `.venv` or `venv` at the root of the project is used for Python.

### Language servers

When a project opens, only the servers of the languages it has files for are started. The others wait until you open one of their files.
To restart one, click its name in the status bar. The **Restart or start a language server…** command (Ctrl+Shift+P) also lists those that are waiting, and **Restart all**.

`lsp` has one part per server. By default:

```json
"lsp": {
  "basedpyright": { "analysis": { "typeCheckingMode": "standard", "autoImportCompletions": true, "diagnosticMode": "openFilesOnly" } },
  "gopls": { "staticcheck": true, "usePlaceholders": true, "completeUnimported": true,
    "hints": { "parameterNames": true, "assignVariableTypes": true, "rangeVariableTypes": true, "constantValues": true } }
}
```

For `golangci-lint`, see [Problems](../coding/problems.md).
