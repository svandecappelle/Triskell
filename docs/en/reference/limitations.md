---
title: "Known limitations"
description: "What Triskell cannot do yet, language by language and tool by tool."
---

# Known limitations

- Tasks: files included by a `Makefile` (`include`) are not read; a path with spaces can only be clicked in a Python traceback.
- macOS is not supported.
- Encodings: UTF-8, and Windows-1252 with Latin-1. A file in another encoding (Latin-2, Shift-JIS…) opens with wrong characters; saving it does not damage the rest, but converting it to UTF-8 does. UTF-16 is refused.
- Git: a file not tracked yet is staged as a whole, not line by line.
- HTTP requests: no environments (`http-client.env.json`), `{% … %}` scripts or proxy. Reusing a value from a response, or accepting a self-signed or company certificate, requires a `.hurl` file.
- `.hurl` files: no `xpath`, no `certificate`, and no proxy, client certificate or output options; no `repeat` either.
- SSH: Linux servers only. Without Node.js 22 on the server, it must be an x86-64 with glibc 2.28 or later (Debian 10, RHEL 8, Ubuntu 20.04). No automatic port forwarding: use the **Ports** button or, on Linux, `LocalForward` in `~/.ssh/config`.
- Perl: expressions are evaluated in the function at the top of the stack; a breakpoint added while the program runs takes effect at the next stop; a program that installs its own `$SIG{__DIE__}` no longer stops on exceptions; standard input is not read while debugging.
- Go without gopls: no going to the implementation or the type, no call hierarchy, no hints in the code; quick fixes limited to imports; packages of a dependency missing from the machine are not offered; a package cannot be renamed; files reserved for another platform are reported, not changed.
- Perl, references and renaming: the code is read, not run. A call on an object of unknown class or a name built at run time is reported, to be checked. A package or a `has` attribute cannot be renamed.
