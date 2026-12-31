---
title: "Problems"
description: "The project's errors and remarks for Go, Python and Perl, golangci-lint included."
---

# Problems

For Go, the **Problems** panel shows the errors of the whole project, closed files included, when the folder opens and then after each save or change on disk.
Python and Perl are only checked in open files. For the whole project in Python, at the cost of a heavier analysis: `"lsp": { "basedpyright": { "analysis": { "diagnosticMode": "workspace" } } }`.

Triskell never downloads a Go dependency on its own. If some are missing, it offers to download them; the command is also in the palette, "Go: download dependencies". It runs `go mod download` in a terminal, with your `GOPROXY`: a company proxy may require the VPN.

If `go` cannot be found, Triskell says so; give its path with `"tools": { "go": "/path/to/go" }`.

## golangci-lint

If it is installed (version 2.1 or later), its remarks are added to **Problems**, using the project's configuration (`.golangci.yml`). It checks all modules when the folder opens, then after each save, at low priority. Over SSH, the server's copy does the work.

- During the analysis, its icon spins in the status bar; afterwards, the tooltip gives the time and the duration.
- **Ctrl+.** on a remark offers the linter's fix when it has one. Nothing is changed without you, even with `fix: true` in the configuration.
- As long as the project does not compile, golangci-lint reports nothing else: the previous remarks stay on screen.
- "too old for your version of Go": it must be built with a Go at least as recent as the project's. Update it, or install it from the **Language tools** view.
- Other options: `"lsp": { "golangci-lint": { "args": ["--config=ci/golangci.yml"] } }`. To turn it off: `"lsp": { "golangci-lint": false }`.
