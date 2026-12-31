---
title: "Triskell on Windows"
description: "Tools to install, terminals, paths and other specifics of Triskell on Windows."
---

# Triskell on Windows

Triskell runs on 64-bit Windows 10 or 11. WSL is not needed. To install it, see [Install Triskell](installation.md).

## Tools to install

Install what you need: Go, Python (python.org), Strawberry Perl, and **[Git for Windows](https://gitforwindows.org)**, recommended even if you do not use Git: its `sh` reads tasks and test commands, which are then written as on Linux. Without it, PowerShell reads them.

## How it differs from Linux

- **Terminals**: PowerShell 7 if installed, otherwise the one that ships with Windows. `"shell": "C:/Program Files/Git/bin/bash.exe"` in the settings selects Git Bash; `cmd` is not supported.
- **Global settings**: `%APPDATA%\triskell\settings.json`. Tools installed by Triskell: `%LOCALAPPDATA%\triskell\tools`.
- **Paths** in the settings: with `/` (`C:/project`), or `\\` in JSON.
- **SSH**: uses the Windows "OpenSSH Client" (Optional features), version 8.4 or later, so Windows 11 or an update. It does not share its connections: each terminal and each forwarded port opens its own. Passwords and passphrases are kept in memory until you disconnect; a one-time code is asked for again.
- **Perl debugger**: no pausing while the program runs, only breakpoints.

## From source

In PowerShell, with Node.js:

```powershell
npm install
npx install-electron
npm start                # or: npm start -- C:\path\to\project
npm run dist             # installer and .zip in release\
```
