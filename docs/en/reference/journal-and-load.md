---
title: "Error log and load"
description: "Find the errors Triskell displayed and follow the processor and memory it uses."
---

# Error log and load

## Error log

The **Log** tab of the bottom panel keeps the error messages displayed by Triskell, even after a restart: date, open folder, and number of times if the same error repeats. The number in parentheses is that of the errors that arrived since your last visit. It also holds Triskell's own internal faults, with their details, useful for reporting them.

The last 200 errors are kept on your machine, nothing is sent. Before copying the log for someone, read it through: a message may mention a path or an address. The output of tasks and tests stays in their terminal.

## Triskell's load

The status bar shows the processor and memory used by Triskell and by everything it started: language servers, terminals, tests, debugger. With a folder opened over SSH, a second summary gives those of the agent on the server. In a narrow window, only the icon remains.

A click (or **View > Triskell's load**) opens it at the bottom of the side bar, where it stays while you work. Its height is set with the mouse, and the chosen display comes back at the next launch.

- **Bars**: processor and memory of each program, then the memory available on the machine.
- **History**: the last fifteen minutes, your machine and the server. The mouse, or the arrow keys, show the values at a given moment and the programs that weighed the most. The history starts from zero at each launch.

100% of processor is one full core. The memory is each program's own, without shared libraries.
