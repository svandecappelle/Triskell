---
title: "Project tasks"
description: "Run make, a script or a linter from Triskell, and add your own tasks."
---

# Project tasks

**Ctrl+Shift+B** lists what the project can do; the last task you ran comes first. Modified files are saved beforehand.

- **Found automatically**, at the root: `Makefile` targets (with their `##` comment), `package.json` scripts, executable files in the root and in `bin`, `script`, `scripts`, then `go build`, `go vet`, golangci-lint, ruff and perlcritic if they are installed.
- **Added by you**, in the settings, global or of the project. `command` is read by `/bin/sh` (on Windows, the one from Git, otherwise PowerShell). The project's list, if it is not empty, replaces the global one:

```json
{
  "tasks": [
    { "name": "Dev server", "command": "go run ./cmd/api --dev", "cwd": "${workspace}", "env": { "PORT": "8080" } }
  ]
}
```

Each task has its own terminal, with its result and buttons to run it again or stop it.
In every terminal, a location such as `main.go:12:3`, `File "app.py", line 3` or `at lib/Calc.pm line 5` opens with a click (Ctrl+click in a program that uses the mouse).
