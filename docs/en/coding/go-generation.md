---
title: "Generate Go code"
description: "Create the test skeleton of a function or the missing methods of an interface."
---

# Generate Go code

From the right-click menu, with **Ctrl+.** on the line of the declaration, from the **Run** menu or from the palette. With or without gopls.

- **Generate a test for the function**: a table of cases to fill in, in the file's `_test.go`. Tests follow the package's convention (`package p` or `package p_test`); anything private goes to `_internal_test.go` if the convention is `p_test`. A test that already exists is opened, never rewritten.
- **Implement an interface**: place the cursor on a type, choose the interface, and the missing methods are added after its own, with the imports. The list offers the interfaces of the project, of the packages the file imports and of common packages (`io`, `net/http`, `sort`…). For another one, import its package first.
- On the "does not implement" error, **Ctrl+.** adds the methods directly.

A new test file is written to disk; an existing file is changed in the editor, and saving it is up to you.
