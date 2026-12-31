---
title: "Set up the SSH connection"
description: "Create a key, name a server in ~/.ssh/config and go through a jump host, from Linux or Windows."
---

# Set up the SSH connection

On the server: Linux, SSH access, and nothing else to install in most cases (see [Known limitations](../reference/limitations.md)). On your machine, a password is enough: enter `user@machine`, or `user@machine:2222` if the port is not 22. A key and a name in `~/.ssh/config` save you from typing everything again.

In the examples, replace `me`, `dev.example.com` and `2222` with your own values.

## From Linux

1. Install the client if it is missing: `sudo apt install openssh-client`.
2. Create a key, if you do not have one already, and send it to the server:

   ```sh
   ssh-keygen -t ed25519
   ssh-copy-id -p 2222 me@dev.example.com
   ```

3. Give the server a name in `~/.ssh/config` (see [Name the server](#name-the-server)), then restrict its permissions: `chmod 600 ~/.ssh/config`.
4. Optional, to avoid entering the passphrase at each connection: `ssh-add ~/.ssh/id_ed25519`.

In WSL, follow these same steps: Triskell reads WSL's `~/.ssh` there, not the Windows one.

## From Windows

In PowerShell.

1. Check the version with `ssh -V`: you need 8.4 or later. If `ssh` cannot be found, add "OpenSSH Client" in **Settings > System > Optional features**.
2. Create a key, if you do not have one already, and send it to the server (`ssh-copy-id` does not exist on Windows):

   ```powershell
   ssh-keygen -t ed25519
   Get-Content $HOME\.ssh\id_ed25519.pub | ssh -p 2222 me@dev.example.com "umask 077; mkdir -p ~/.ssh; tr -d '\r' >> ~/.ssh/authorized_keys"
   ```

3. Give the server a name in `C:\Users\<you>\.ssh\config`, without a `.txt` extension (see [Name the server](#name-the-server)). The first command creates the file; if it already exists, it shows an error and leaves it alone:

   ```powershell
   New-Item $HOME\.ssh\config
   notepad $HOME\.ssh\config
   ```

4. Optional, to avoid entering the passphrase at each connection: enable the key agent, once, in an **administrator** PowerShell:

   ```powershell
   Set-Service ssh-agent -StartupType Automatic
   Start-Service ssh-agent
   ```

   Then, in a regular PowerShell: `ssh-add $HOME\.ssh\id_ed25519`.

On Windows, Triskell ignores the `LocalForward` entries of this file: use the **Ports** button.

## Name the server

The `~/.ssh/config` file is the same on Linux and Windows; `~` means your home folder in both cases.

```
Host dev-server
    HostName dev.example.com
    User me
    Port 2222
    IdentityFile ~/.ssh/id_ed25519

# Machine that can only be reached through the first one
Host internal
    HostName 10.0.0.12
    User me
    ProxyJump dev-server
```

Try it in a terminal first: `ssh dev-server`. If the connection opens, the name works in Triskell too: **Ctrl+Shift+R** offers it in the list, and `triskell ssh://dev-server/home/me/project` opens the folder directly.

On the first connection, the server's fingerprint is displayed: compare it with the one given by its administrator before accepting.
