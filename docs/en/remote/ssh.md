---
title: "Remote folder over SSH"
description: "Open a folder on a server: files, languages, tests and debugger run there."
---

# Remote folder over SSH

**Ctrl+Shift+R** (or **File > Open a remote folder**): choose a server, then a folder. At startup: `triskell ssh://user@machine/path`.

- **Everything runs on the server**: files, search, Git, language servers, terminals, tasks, tests and debugger. Go, Python and Perl are therefore the server's; what is missing is installed there from the Language tools view.
- **The connection goes through your machine's `ssh`**: `~/.ssh/config`, key agent and jump hosts (`ProxyJump`) work. Password, passphrase and server fingerprint are asked for in a window; Triskell does not store them.
- **First connection**: Triskell installs itself in `~/.cache/triskell` on the server (about 170 MB), without special rights or internet access. It sends about 50 MB, or 6 MB if Node.js 22 or later is already there. Copies from earlier versions, unused for a day, are deleted on connection, unless another window is still using them.
- **Lost connection**: a banner offers to reconnect. Unsaved text is kept on your machine; terminals and running programs are stopped.
- **Ports**: the **Ports** button of the status bar (or **File > Server ports**) makes a service on the server reachable on `localhost`, with the same number if it is free. The list shows the server's open ports; `172.18.0.2:8080` reaches another machine or a container as seen from the server. In a terminal, clicking `http://localhost:8080` forwards the port and opens the browser.
  - Only your machine has access to it, but so do all its programs. Forwarded ports come back after a reconnection and stop with Triskell.
- **Settings**: your machine's apply, except `tools`, read from the server's `~/.config/triskell/settings.json`. Project settings count as usual.
- **Git**: pushes use the server's keys, or your machine's with `ForwardAgent yes`.

## See also

- [Set up the SSH connection](ssh-setup.md): key, server name and jump host.
- [Known limitations](../reference/limitations.md): supported servers.
