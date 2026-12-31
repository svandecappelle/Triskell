---
title: "Release a version"
description: "Build and release a version of Triskell with GitHub Actions, or distribute it from an internal server."
---

# Release a version

On GitHub, **Actions > Version > Run workflow**, choose the type, then **Run workflow**. From the command line: `gh workflow run version.yml -f type=correctif`.

| Type | Number |
|---|---|
| `correctif` (fix) | 0.2.0 → 0.2.1 |
| `nouveautes` (new features) | 0.2.0 → 0.3.0 |
| `majeure` (major) | 0.2.0 → 1.0.0 |
| `actuel` (current) | the one in `package.json`, with the text of `NOUVEAUTES.md` |
| `essai` (trial) | unchanged; everything is built and tried, nothing is uploaded |

GitHub (`.github/workflows/version.yml`) runs the tests, builds and tries the Linux and Windows packages, then, if everything succeeded, commits the number to `main`, creates the tag and fills in a **draft** release on the [Releases](https://github.com/svandecappelle/Triskell/releases) page. Read it through and click **Publish release**: Triskell then offers it to everyone. The "Publier aussitôt" (*Publish immediately*) box skips this review. An "INCOMPLET" (*incomplete*) draft comes from a failed attempt; the next one deletes it. Then run `git pull` to get the new number.

## Access to the repository

The repository is public: Triskell offers the update to everyone, without a GitHub account. For versions in a private repository, only people with access to it receive the updates, with `gh`. On a personal account, anyone invited to a private repository can also write to it, and therefore release a fake version; an organization allows read-only access.

The address (`RELEASES` in `scripts/dist.mjs`) is written into each package.

The packages are not signed: anyone who can write to the repository, or to the server that distributes the versions, can release a fake one. Restrict access to it.

## Internal server

For an internal server: `TRISKELL_UPDATE_URL=https://server/triskell npm run dist`, then upload the packages there and, last, the `latest*.yml` files from `release/`.
