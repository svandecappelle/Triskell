---
title: "Several folders"
description: "Open several projects in the same window, each with its own tools, Git repository and settings."
---

# Several folders

**File > Add a folder to the workspace**, or the explorer icon, opens one more project next to the first, without closing anything. Right-click an added folder to remove it: its files stay on disk.

- Explorer, editing, search and replace, Ctrl+P and Ctrl+T cover all folders; paths then start with the folder name.
- **Git**: the view has one part per repository, with its branch, commit message and buttons. Margin, blame and history follow the file on screen; the status bar and the palette commands act on its repository. Two folders of the same repository share the same part.
- **Each project keeps its own tools**: language servers, `.venv`, tests, tasks, launch configurations and `.triskell/settings.json`. Running, debugging, new terminals, language tools and "Project settings" concern the project of the file on screen; the lists of tests, tasks and launches bring all projects together.
- The language servers of an added folder start when you open its first file in that language: its problems appear at that point. The status bar shows those of the project on screen.
- "Run all" goes through the projects one after the other. Renaming a symbol only changes files of its own project.
- The first folder is the **main** one: its theme, shortcuts and text size apply to the whole window.
- The whole set comes back when you reopen the main folder, at startup or from the recent folders. A folder that no longer exists stays listed as "not found".
- All of them must be on your machine, or on the same SSH server. A folder cannot contain another one.
- Trust is asked for each folder. To change your mind after refusing, remove the folder and add it again.
