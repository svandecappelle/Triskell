---
title: "Docker and Podman containers"
description: "Logs, terminal, restart and ports of containers, on your machine or on the server."
---

# Docker and Podman containers

The **Docker** tab of the bottom panel (or **Go > Docker containers**) lists the containers of your machine, or of the remote folder's server, and refreshes every 2 seconds. Those of the open folder come first: started by its `docker compose`, or whose name contains the folder's.

- **Logs**: clicking a container shows its last 1,000 lines, then follows what comes next. Any `file.go:12` in them can be clicked. After a restart, or if tests recreate a container with the same name, following resumes by itself and the earlier lines remain. **Times** adds the time of each line.
- **Actions**: start, stop, restart, open a terminal in the container. Stopping or restarting a container that does not come from the folder asks for confirmation.
- **Ports**: clicking a port gives its address. With a folder opened over SSH, it is first forwarded to your machine, even if it is not published.
- **Podman**: it is used by itself if installed without Docker. Otherwise, `"containers": "podman"` in the settings selects it. The value is a command with its options, for example `"sudo -n podman"` or `"docker --context other"`. Without `root`, the address of a Podman container cannot be reached: only its published ports open.
- With a folder opened over SSH, `containers` and `databases` are read from the project's settings or from the server's (`~/.config/triskell/settings.json`), not from your machine's.
- With Docker, your account must be in the `docker` group. Triskell never deletes a container and does not read their environment variables.
- Closing a terminal exits the container's shell. If a program is still running in it, or if Triskell is closed first, Docker leaves it running until the container stops.
