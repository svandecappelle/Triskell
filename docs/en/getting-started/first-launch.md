---
title: "First launch"
description: "Trust a folder, install the language tools and see what Triskell offers for Go, Python and Perl."
---

# First launch

## Open a folder

**Ctrl+O** opens a folder on your machine, **Ctrl+Shift+R** a [remote folder](../remote/ssh.md).

Language servers, Git, tests and the debugger can run code from the project (`perl -c` runs `BEGIN` blocks).
A request in a `.http` or `.hurl` file can send project files and environment variables.
Triskell therefore asks for your consent the first time you open a folder; without it, it only lets you edit.

## Install the language tools

Open the **Language tools** view (tools icon) to install what is missing.
Everything goes to `~/.local/share/triskell/tools`, or `%LOCALAPPDATA%\triskell\tools` on Windows. Your machine's `GOPROXY` and `pip.conf` are respected.

## What Triskell offers for each language

| | Go | Python | Perl |
|---|---|---|---|
| Syntax errors, unresolved references | built in (`go list`), or gopls* | basedpyright (built in), ruff* | PerlNavigator (built in), `perl -c` |
| Completion | built in (`go/types`), or gopls* | basedpyright (built in) | PerlNavigator (built in) |
| Definition, references, hover | built in (`go/types`), or gopls* | basedpyright (built in) | PerlNavigator (built in), references built in |
| Implementation, type, call hierarchy | gopls* | basedpyright (built in) | |
| Renaming | built in, checked before being applied, or gopls* | basedpyright (built in) | built in, checked before being applied |
| Parameter hints | built in, or gopls* | basedpyright (built in) | PerlNavigator (built in) |
| Imports added and sorted | built in, or gopls* | basedpyright (built in), ruff* | |
| Style remarks and likely mistakes | golangci-lint* | ruff* | perlcritic (system package) |
| Formatting | `gofmt`, or gopls* | ruff* | perltidy (system package) |
| Debugging | Delve* | debugpy* | built in, on top of `perl -d` |
| Tests | `go test` | pytest (in the project) | `prove` |

\* to be installed from the Language tools view.
