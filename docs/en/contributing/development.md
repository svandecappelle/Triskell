---
title: "Develop Triskell"
description: "Build, test and package Triskell, and find your way around its code."
---

# Develop Triskell

To run Triskell from source, see [Install Triskell](../getting-started/installation.md).

## Commands

```sh
npm run typecheck
npm test          # Delve and debugpy tests are skipped if the tool is missing
npm run dist      # packages for the current system: .deb and AppImage, or Windows installer, in release/
npm run dist:all  # on Linux: both
```

## Pull request tests

On every pull request, GitHub (`.github/workflows/tests.yml`) checks types and runs all the tests on Linux, and the unit tests on Windows. A new push stops the tests of the previous one. If an application test fails, its screenshots are attached to the result for three days.

A pull request that only touches `docs/`, `README.md` or `SUIVI.md` does not run these tests. To run them on a branch without a pull request: **Actions > Tests > Run workflow**.

## Packages

`npm run dist -- linux win --dir` chooses the systems; `--dir` stops at the application folder, which is faster. Linux also builds the Windows package: a `.zip`, plus an installer if Wine is present. Windows only builds its own, and then downloads from nodejs.org the Node.js meant for SSH servers; without a network, the server will need Node.js 22. macOS is not supported.

`node scripts/smoke.mjs <program>` checks that a package starts. To release a version, see [Release a version](releasing.md).

## Code layout

In the code, paths are always written with `/`: go through `src/main/paths.ts`, `spawn.ts` and `which.ts` rather than `node:path` and `node:child_process`.

- `src/main`: files, Git, tests, tools, processes
- `src/agent`: the part sent to a server to open a folder over SSH; `src/main/workspace.ts` is common to both
- `src/renderer`: interface; `lsp.ts` connects the servers to Monaco
- `src/shared`: LSP and DAP protocols
- `src/shared/i18n.ts` and `en.ts`: interface language, see below
- `src/go-lsp` and `resources/go`: Go analysis without gopls
- `src/go-lint`: golangci-lint in "Problems"
- `src/perl-lsp`: Perl references and renaming
- `src/perl-dap`: Perl debugger

## Translations

Texts are written in French in the code, inside `` tr`…` ``. Their English version is in `src/shared/en.ts`, under the French text, where `{0}`, `{1}`… stand for the values:

```ts
tr`Valider ${count} fichier(s)`
// en.ts
'Valider {0} fichier(s)': 'Commit {0} {0|file|files}',
```

`{0|file|files}` agrees with the first value. The messages of the Go helper are in `resources/go/messages.go`. `test/i18n.test.ts` fails if a text is not translated, if a translation is no longer used, or if French is written outside `tr`. To try another system language, set `TRISKELL_LOCALE=fr` or `TRISKELL_LOCALE=en`.

## Documentation

The pages of `docs/fr` and `docs/en` produce the [site](https://svandecappelle.github.io/Triskell/) and the [wiki](https://github.com/svandecappelle/Triskell/wiki). To see the site while writing:

```sh
cd docs
npm ci
npm run dev
```

`npm run build` builds it, and fails if a link leads to no page. `npm run wiki -- <folder>` writes the wiki pages and also checks the anchors.

- A new page has the same file name in both languages, a `title` and a `description` in its header, and a line in the contents of `index.md`: the menus of the site and of the wiki come from it.
- `.github/workflows/documentation.yml` builds everything for each pull request that touches `docs/`, and publishes from `main`.
- The wiki is not edited online: the next publication would replace the change. A page added by hand, under another name, stays there.

## Icons

Triskell's icon is in `build/icon.svg`, and in `build/icon-petit.svg` up to 48 px. After a change, `npm run icons` rebuilds all sizes. The Go and Python logos and the Perl camel are trademarks of their owners.

## Third-party components

File icons: [seti-ui](https://github.com/jesseweed/seti-ui) (MIT). Markdown preview: [marked](https://github.com/markedjs/marked) (MIT) and [DOMPurify](https://github.com/cure53/DOMPurify) (Apache 2.0 or MPL 2.0).

Triskell is distributed under the MIT license: see [LICENSE](https://github.com/svandecappelle/Triskell/blob/main/LICENSE). The components it bundles keep their own.
