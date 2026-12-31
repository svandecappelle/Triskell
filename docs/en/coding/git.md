---
title: "Git"
description: "Commit, compare, switch branches, synchronize and resolve conflicts without leaving Triskell."
---

# Git

Triskell never forces a push (`push --force`).

## Changes and commits

- **Commit**: file by file, block by block (bar above a comparison), amend or undo the last commit.
- **Modified files**: as a list or a tree (button of the section), with added and deleted lines. A folder of the tree can be staged or discarded in one go. The buttons of a row stay visible once it is selected.
- **In the explorer**: letter and color for each modified file (`M`, `A`, `?` untracked, `U` conflict), a dot on the folders that contain some, ignored files and folders in gray. Right-click > **View changes** opens the comparison.

## History and comparisons

- **History**: branch graph, details of a commit on click, cherry-pick and revert on right-click, history of a single file.
  - **Search**: the field at the top of the history finds text in the message, an author (name or address) or the start of a commit ID. It searches the current branch, or all of them if they are displayed; a commit ID is found everywhere.
- **Compare** two branches or two commits: button on a branch, right-click on a commit, button of the history or palette. The "Comparison" section lists the files that differ and the commits specific to each side, and follows the branches as they move forward. **Only what … brings** leaves out what the other branch changed since they diverged.

## Branches and synchronization

- **Branches**: create, rename, delete, merge, track a remote branch. Double-click or Enter to switch branches. **Stashes**: set aside and restore.
- **Synchronize**: pulls, then pushes. The numbers date from the last check of the remote repository. A branch that is not there yet shows **Publish the branch** instead.
- **Current changes in the way**: to switch branches or pull, Triskell offers to stash them, then to restore them. Whatever cannot be restored stays in the stashes.
- **Push rejected because the remote repository has moved forward**: Triskell offers to merge or rebase, then to push.

## Conflicts

Click a file in conflict to open it in three panes: the current version on the left, the result in the middle, the incoming version on the right.

- For each conflict: keep the left, the right or both, with the arrows in the margin or the bar at the top. The result can also be edited by hand and Ctrl+Z undoes. Alt+F5 goes to the next conflict.
- "Mark as resolved" saves and stages the file; you then continue or abort the operation.
- During a rebase, the left is the target branch and the right is your commit: the titles remind you of this.
- Binary file, or file deleted on one side: keep one whole version with the arrows in the list.

## In the editor

Added, modified and deleted lines in the margin (click to compare, Alt+F5 for the next one), author of the current line. From the right-click menu in the code, or from the palette:

- **Compare with the previous version**: your current changes, saved or not, against the last commit; without changes, what the file's last commit changed. The arrows above move from one version to another, renames included.
- **File history**: its commits, in the Git view.
- **Show or hide the author of each line**: a column to the left of the code, kept from one launch to the next. Click a name to show its commit; click the commit ID to also open what it changed in the file.
