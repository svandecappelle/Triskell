---
title: "Custom test commands"
description: "Replace the built-in test runner with your own command: container, team script, debugging and coverage in Go."
---

# Custom test commands

## The assistant

**The assistant** (gear of the Tests view, or **Configure test commands** in the palette) writes these settings for you. **For** chooses where: this project, or all projects. It fills the empty fields from a template: the usual commands (`go test`, `dlv`, pytest, `prove`), or your own, see below.
For each language, the Tests view tells whether your command or the built-in runner will be used; so do the tooltips of the buttons above the tests.

## The testCommands setting

`testCommands` replaces the runner of a language (`go`, `python`, `perl`) with your command, read by `/bin/sh`. For example:

```json
{
  "testCommands": {
    "go": {
      "command": "docker compose run --rm tests go test -v -run='^{TestName}$' ./{Dir}",
      "all": "docker compose run --rm tests go test -v ./..."
    },
    "python": "pytest -v {File}::{TestName}"
  }
}
```

- `{File}`: file of the test. `{Dir}`: its folder, for tools that do not accept a file. Both start from the project folder, or from the Go module if it is in a subfolder; the command is run there.
- `{TestName}`: name of the test. For a whole Go package, it is `.*`; for a whole Python file, `::{TestName}` is removed.
- `{FunctionName}`: in Python, the function alone, without its classes or the parameters of the case: `test_a` for `TestCase::test_a[1]`, which therefore runs all its cases. For a class, its name. For a whole file, `::{FunctionName}` and `-k {FunctionName}` are removed. Elsewhere, same as `{TestName}`. Example: `pytest -v {File} -k {FunctionName}`; note that `-k` looks for this text anywhere in the name of the test, of its class and of its file: `test_a` also runs `test_ab`, and all of `test_app.py`. To be sure to run a single test, keep `{File}::{TestName}`.
- `all` (optional): runs all the tests at once, without placeholders. Otherwise, the command is run package by package or file by file.
- Folder opened over SSH: the command runs on the server, with the server's environment. `remote` (optional) controls this case: `true` (default) for the same command, `false` for the built-in runner, another command, or an object with `command` and `all`.
- The command runs in a terminal, which shows the machine and where you can answer its questions. "Stop" sends it Ctrl+C.
- Results are read from its output (`go test`, pytest, prove); `-v` gives the result of each test. If no result is recognized, no test is marked as passed.

## Debugging and coverage in Go

**Debug** and **Coverage** keep the built-in runner, except in Go with `debug` and `coverage`:

```json
"go": {
  "command": "…",
  "debug": "docker compose run --rm -p 127.0.0.1:{Port}:{Port} tests dlv test ./{Dir} --headless --listen=:{Port} --api-version=2 -- -test.v -test.run='^{TestName}$'",
  "coverage": {
    "command": "go test -v -coverprofile={Profile} -run='^{TestName}$' ./{Dir}",
    "all": "go test -v -coverprofile={Profile} ./..."
  }
}
```

- `debug` starts Delve as a server (`dlv test --headless`) on `{Port}`, a free port chosen by Triskell. In a container, publish this port on `127.0.0.1` only: Delve does not ask for a password. Triskell connects as soon as Delve is listening and finds the project's files, even if the container gives them another path.
- Breakpoints can be added and removed at any time, even while the test is running: click in the margin or F9, Shift+click for a condition.
- `coverage` writes a `go test -coverprofile` profile to `{Profile}`. In a container, write it inside the project and then copy it: `… && cp coverage.out {Profile}`. For a single test or package, only the files reached and those of the package are displayed.
- A separate `remote` command has its own `debug` and `coverage`.

## Templates

To reuse the commands of a team script across several projects, give them a name in `~/.config/triskell/settings.json`. The assistant then offers them in its list.

```json
"testTemplates": {
  "Team script": {
    "go": { "command": "my_tests.sh --run='^{TestName}$' {Dir}", "all": "my_tests.sh" },
    "perl": "my_tests.sh {File}"
  }
}
```
