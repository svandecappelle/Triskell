---
title: "Triskell"
description: "Go, Python and Perl in a single desktop IDE, for Linux and Windows."
---

# Triskell

![Triskell logo: three linked spirals, one for Go, one for Python, one for Perl](../assets/logo.svg)

**Go, Python and Perl in a single desktop IDE, for Linux and Windows.**

A service in Go, some scripts in Python, a Perl foundation nobody ever rewrote: many projects mix these languages, and Perl often has the weakest tooling of the three. Triskell treats them as equals: completion, navigation, renaming, tests and debugging, with the same shortcuts. Hence its name and its logo, three spirals linked into a single sign.

- **Ready to use**: completion and navigation are built in for all three languages, with no plugin to choose. Optional tools (gopls, ruff, Delve…) are installed from the application.
- **From code to commit**: tests and coverage right above the code, project tasks, Git history and three-pane conflict resolution.
- **The environment around your code**: logs of Docker or Podman containers, and PostgreSQL tables that refresh while a test runs.
- **Remote feels like local**: open a folder over SSH, and the tools, tests and debugger run on the server.
- **Nothing behind your back**: a project's code is not run without your consent, updates do not install themselves either, and the error log stays on your machine.

Triskell is free software under the MIT license, built with Electron and Monaco, the editor of VS Code.

> **The interface is in English or French.** Triskell follows the language of your system; to choose it yourself, use **View > Interface language…** or the [`language`](reference/settings.md#interface-language) setting.

## Contents

### Getting started

- [Install Triskell](getting-started/installation.md): install Triskell on Linux and Windows from a package, or run it from source.
- [Triskell on Windows](getting-started/windows.md): tools to install, terminals, paths and other specifics of Triskell on Windows.
- [Triskell in WSL](getting-started/wsl.md): run or install Triskell in WSL 2, with its window displayed through WSLg.
- [First launch](getting-started/first-launch.md): trust a folder, install the language tools and see what Triskell offers for Go, Python and Perl.
- [Updates](getting-started/updates.md): how Triskell looks for, downloads and installs its new versions, and how to add it to the applications menu.

### Editor

- [Keyboard shortcuts](editor/keyboard-shortcuts.md): Triskell's default shortcuts: navigation, running, debugging, tests and text size.
- [Neovim and Emacs](editor/neovim-emacs.md): use Neovim or Emacs shortcuts in Triskell's editor.
- [Files and tabs](editor/files-and-tabs.md): create a file, find recent ones, split the editor, choose a file's language and encoding, and restore your session.
- [Search](editor/search.md): go to a symbol in the project, search for text and replace it across all files.
- [Find your way in the code](editor/landmarks.md): file outline, path above the code, bookmarks, TODO list and hints in the code.
- [Several folders](editor/workspaces.md): open several projects in the same window, each with its own tools, Git repository and settings.
- [Markdown preview](editor/markdown-preview.md): see a formatted Markdown file next to its text, as you type.

### Coding

- [Problems](coding/problems.md): the project's errors and remarks for Go, Python and Perl, golangci-lint included.
- [Generate Go code](coding/go-generation.md): create the test skeleton of a function or the missing methods of an interface.
- [Project tasks](coding/tasks.md): run make, a script or a linter from Triskell, and add your own tasks.
- [Debugging](coding/debugging.md): debug a Go, Python or Perl program or test: breakpoints, stepping, launch configurations.
- [Git](coding/git.md): commit, compare, switch branches, synchronize and resolve conflicts without leaving Triskell.

### Testing

- [Run the tests](testing/running-tests.md): run, debug and rerun Go, Python and Perl tests from the code or from the Tests view.
- [Custom test commands](testing/custom-commands.md): replace the built-in test runner with your own command: container, team script, debugging and coverage in Go.
- [Test coverage](testing/coverage.md): see in the editor which lines were run by the tests, in Go, Python and Perl.

### Tools

- [HTTP requests](tools/http-requests.md): write HTTP calls in a .http file and read the response next to it.
- [Chained calls with Hurl](tools/hurl.md): chain HTTP calls in a .hurl file: values carried from one response to the next, and checks.
- [Test database](tools/database.md): follow the tables and data of a PostgreSQL database while the tests run.
- [Docker and Podman containers](tools/containers.md): logs, terminal, restart and ports of containers, on your machine or on the server.

### Remote

- [Remote folder over SSH](remote/ssh.md): open a folder on a server: files, languages, tests and debugger run there.
- [Set up the SSH connection](remote/ssh-setup.md): create a key, name a server in ~/.ssh/config and go through a jump host, from Linux or Windows.

### Reference

- [Settings](reference/settings.md): the global and project settings files, and all their keys.
- [Themes](reference/themes.md): choose a theme, customize it and share it with the team.
- [Error log and load](reference/journal-and-load.md): find the errors Triskell displayed and follow the processor and memory it uses.
- [Known limitations](reference/limitations.md): what Triskell cannot do yet, language by language and tool by tool.

### Contributing

- [Develop Triskell](contributing/development.md): build, test and package Triskell, and find your way around its code.
- [Release a version](contributing/releasing.md): build and release a version of Triskell with GitHub Actions, or distribute it from an internal server.
