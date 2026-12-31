---
title: "Triskell in WSL"
description: "Run or install Triskell in WSL 2, with its window displayed through WSLg."
---

# Triskell in WSL

You need WSL 2, on Windows 11 or an up-to-date Windows 10 (`wsl --update` in PowerShell, then `wsl -l -v` to check the version): the window shows up in Windows thanks to WSLg. *These steps have not been tried yet.*

In Ubuntu 24.04 (on 22.04: `libgtk-3-0` and `libasound2`), with Node.js installed inside WSL, not the Windows one:

```sh
sudo apt update
sudo apt install -y git build-essential python3 libnss3 libgtk-3-0t64 libasound2t64 libgbm1 xdg-utils
```

Copy the project into WSL, without `node_modules`, for example to `~/triskell`, then follow the "From source" steps of [Install Triskell](installation.md). Avoid `/mnt/c`: it is slow, file changes are poorly detected there and the sandbox cannot be enabled.

To install Triskell in WSL: `npm run dist`, then `sudo apt install ./release/triskell_<version>_amd64.deb`. For the Docker view, enable WSL integration in Docker Desktop.
