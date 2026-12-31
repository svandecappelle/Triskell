---
title: "Debugging"
description: "Debug a Go, Python or Perl program or test: breakpoints, stepping, launch configurations."
---

# Debugging

Triskell debugs Go with Delve, Python with debugpy, and Perl with its own debugger, on top of `perl -d`. Delve and debugpy are installed from the [Language tools](../getting-started/first-launch.md) view.

## Start

**F5** debugs the active file; in Go, that means its whole package. The program's arguments are entered in the **Debugging** view, where you can also choose a launch configuration.

To debug a test, use **Debug** above it: see [Run the tests](../testing/running-tests.md).

| Shortcut | Action |
|---|---|
| F5 | debug, or continue |
| Shift+F5 | stop debugging |
| F9 | add or remove a breakpoint |
| F10 | step over |
| F11 / Shift+F11 | step into the function / step out |

## Breakpoints

- Click on a line number or to its left, F9, or right-click in the code.
- **Shift+click** or right-click to the left of the number: choose when to stop.
- They come back with the folder's session.

| Choice | Effect | Example |
|---|---|---|
| **Stop if…** | only when the condition is true | `total > 100` |
| **Stop on the Nth hit…** | `3`: only the third; `>=3`: from the third on; `%3`: one in three | `%100` |
| **Write a message, without stopping…** | writes to the **Debug console**; each expression in braces is replaced by its value | `i is {i}` |

These choices can be combined: with a condition, only the hits where it is true are counted. In the margin, a diamond marks a condition or a hit count, a triangle marks a message.

## Exceptions

At the bottom of the **Debugging** view, tick the exceptions to stop on. The choice is made per language, takes effect immediately and comes back with the folder's session.

| Language | Choices | At first |
|---|---|---|
| Go | unrecovered panic, fatal error | both |
| Python | all, those your code does not catch, those that end the program | those that end the program |
| Perl | all, even those caught by `eval`, or those that end the program | those that end the program |

- In Go, these choices need Delve 1.26 or later; earlier versions always stop on both.
- In Python, with both **All** and **Those that end the program**, the final error stops twice.

## When stopped

The **Debugging** view shows the **Variables**, the **Watched expressions**, the **Call stack** and the **Breakpoints**. The **Debug console** is in the bottom panel.

The [SQL](../tools/database.md) tab lets you see the state of a PostgreSQL database at a breakpoint.

## Launch configurations

In the [settings](../reference/settings.md), global or of the project:

```json
"launch": [
  { "name": "API", "language": "go", "program": "cmd/api", "args": ["--dev"], "env": { "PORT": "8080" } }
]
```

- `name`, `language` (`go`, `python` or `perl`) and `program` are required; `args`, `cwd` and `env` are optional.
- Paths start from the project folder; `${workspace}` refers to it too.
- Without `cwd`, the program is started in the project folder; in Go, in the folder of `program`, or in its parent folder if `program` is itself a folder.

## Limitations in Perl

- Expressions are evaluated in the function at the top of the stack.
- A breakpoint added while the program runs takes effect at the next stop; so does the choice of exceptions.
- A program that installs its own `$SIG{__DIE__}` no longer stops on exceptions.
- Standard input is not read while debugging.
- On Windows, no pausing while the program runs, only breakpoints.
