---
title: "Install Triskell"
description: "Install Triskell on Linux and Windows from a package, or run it from source."
---

# Install Triskell

Triskell runs on 64-bit Linux and Windows 10 or 11. macOS is not supported.

## From a package

Packages are on the project's [Releases](https://github.com/svandecappelle/Triskell/releases/latest) page.

| System | File | Installation |
|---|---|---|
| Debian, Ubuntu | `triskell_<version>_amd64.deb` | `sudo apt install ./triskell_<version>_amd64.deb` |
| Other Linux distributions | `Triskell-<version>.AppImage` | make the file executable (`chmod +x`), then run it |
| Windows | `Triskell-<version>-win-x64.exe` | run the installer |
| Windows, without installing | `Triskell-<version>-win-x64.zip` | extract it, then run `Triskell.exe` |

The packages are not signed: Windows may show a warning the first time you run them.

The AppImage does not add itself to the applications menu: see [Updates](updates.md).

## From source

You need Git and Node.js.

```sh
git clone https://github.com/svandecappelle/Triskell.git
cd Triskell
npm install
npx install-electron     # downloads the Electron binary
npm run setup:sandbox    # Ubuntu 24.04+ only, once: enables the sandbox (sudo)
npm start                # or: npm start -- /path/to/project
```

On Linux without sudo access: `npm run start:no-sandbox`. Chromium then loses its isolation; use it only with projects you trust.

On Windows, run the same commands in PowerShell, without `setup:sandbox`.

## What next

- [Triskell on Windows](windows.md): how it differs from Linux.
- [Triskell in WSL](wsl.md).
- [First launch](first-launch.md): install the tools for each language.
