---
title: "Updates"
description: "How Triskell looks for, downloads and installs its new versions, and how to add it to the applications menu."
---

# Updates

Triskell looks for a new version shortly after it starts, then every six hours. When it finds one, its number appears in the status bar: click it to read what is new, download it, then choose **Restart and update**. Nothing is downloaded or installed without your consent, and tabs and unsaved text come back after the restart. **Help > Check for updates** answers right away, even for a version you skipped. **Help > About Triskell** shows the installed version.

## Depending on the installation

| Installation | Update |
|---|---|
| AppImage | the file is replaced in place and keeps its name; its folder must be writable |
| `.deb` | installed by `apt-get`, after the administrator password (`pkexec`) |
| Windows installer | Triskell closes, the installer shows an animated bar while copying, which may take several minutes, then Triskell reopens by itself; Windows asks for permission if Triskell is installed for all users |
| Windows `.zip`, or when replacing is not possible | link to the download page |
| From source | none: `git pull`, then `npm start` |

## AppImage: applications menu

The AppImage does not add itself to the applications menu, and its file keeps a generic icon. **Help > Add Triskell to the applications menu** puts it there, without `sudo`: started from the menu, Triskell has its own icon in the dock and can be pinned. The entry follows the AppImage if you move or rename it, as soon as you run it again. **Help > Remove Triskell from the applications menu** deletes the two files it created, `applications/triskell.desktop` and `icons/triskell.png` in `~/.local/share`.

## Access to the versions

Versions come from the project's [Releases](https://github.com/svandecappelle/Triskell/releases) page, which is public: no account is needed.

If you use a package built for a **private** repository, install [`gh`](https://cli.github.com), GitHub's command-line tool, then run `gh auth login` once with an account that has access to it. Triskell then asks `gh` for its token at each check; it does not store it and only sends it to GitHub.

## Stop looking for updates

Add `"updates": false` to the [global settings](../reference/settings.md); a project's settings have no effect on this.
