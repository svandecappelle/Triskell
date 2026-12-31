---
title: "Développer Triskell"
description: "Compiler, tester et empaqueter Triskell, et s'y retrouver dans son code."
---

# Développer Triskell

Pour lancer Triskell depuis les sources, voir [Installer Triskell](../getting-started/installation.md).

## Commandes

```sh
npm run typecheck
npm test          # les tests Delve et debugpy sont ignorés si l'outil manque
npm run dist      # paquets du système où l'on est : .deb et AppImage, ou installateur Windows, dans release/
npm run dist:all  # sous Linux : les deux
```

## Tests des demandes de fusion

À chaque demande de fusion, GitHub (`.github/workflows/tests.yml`) vérifie les types et lance tous les tests sous Linux, et les tests unitaires sous Windows. Un nouvel envoi arrête les tests du précédent. Si un test de l'application échoue, ses captures d'écran sont jointes au résultat pendant trois jours.

Une demande qui ne touche que `docs/`, `README.md` ou `SUIVI.md` ne lance pas ces tests. Pour les lancer sur une branche sans demande de fusion : **Actions > Tests > Run workflow**.

## Paquets

`npm run dist -- linux win --dir` choisit les systèmes ; `--dir` s'arrête au dossier de l'application, plus rapide. Linux construit aussi le paquet Windows : un `.zip`, plus un installateur si Wine est présent. Windows ne construit que le sien, et télécharge alors sur nodejs.org le Node.js destiné aux serveurs SSH ; sans réseau, il faudra Node.js 22 sur le serveur. macOS n'est pas pris en charge.

`node scripts/smoke.mjs <programme>` vérifie qu'un paquet démarre. Pour diffuser une version, voir [Publier une version](releasing.md).

## Organisation du code

Dans le code, les chemins s'écrivent toujours avec `/` : passer par `src/main/paths.ts`, `spawn.ts` et `which.ts` plutôt que par `node:path` et `node:child_process`.

- `src/main` : fichiers, Git, tests, outils, processus
- `src/agent` : partie envoyée sur un serveur pour ouvrir un dossier par SSH ; `src/main/workspace.ts` est commun aux deux
- `src/renderer` : interface ; `lsp.ts` relie les serveurs à Monaco
- `src/shared` : protocoles LSP et DAP
- `src/shared/i18n.ts` et `en.ts` : langue de l'interface, voir plus bas
- `src/go-lsp` et `resources/go` : analyse Go sans gopls
- `src/go-lint` : golangci-lint dans « Problèmes »
- `src/perl-lsp` : références et renommage Perl
- `src/perl-dap` : débogueur Perl

## Traductions

Les textes sont écrits en français dans le code, dans `` tr`…` ``. Leur version anglaise est dans `src/shared/en.ts`, sous le texte français, où `{0}`, `{1}`… sont les valeurs :

```ts
tr`Valider ${count} fichier(s)`
// en.ts
'Valider {0} fichier(s)': 'Commit {0} {0|file|files}',
```

`{0|file|files}` s'accorde avec la première valeur. Les messages du programme d'aide de Go sont dans `resources/go/messages.go`. `test/i18n.test.ts` échoue si un texte n'est pas traduit, si une traduction ne sert plus, ou si du français est écrit hors de `tr`. Pour essayer une autre langue du système : `TRISKELL_LOCALE=fr` ou `TRISKELL_LOCALE=en`.

## Documentation

Les pages de `docs/fr` et `docs/en` produisent le [site](https://svandecappelle.github.io/Triskell/) et le [wiki](https://github.com/svandecappelle/Triskell/wiki). Pour voir le site pendant l'écriture :

```sh
cd docs
npm ci
npm run dev
```

`npm run build` le construit, et échoue si un lien ne mène à aucune page. `npm run wiki -- <dossier>` écrit les pages du wiki et contrôle aussi les ancres.

- Une nouvelle page a le même nom de fichier dans les deux langues, un `title` et une `description` en en-tête, et une ligne dans le sommaire de `index.md` : le menu du site et celui du wiki en viennent.
- `.github/workflows/documentation.yml` construit le tout à chaque demande de fusion qui touche `docs/`, et publie depuis `main`.
- Le wiki ne se modifie pas en ligne : la publication suivante remplacerait le changement. Une page ajoutée à la main, sous un autre nom, y reste.

## Icônes

L'icône de Triskell est dans `build/icon.svg`, et dans `build/icon-petit.svg` jusqu'à 48 px. Après un changement, `npm run icons` refait toutes les tailles. Les logos de Go et de Python et le chameau de Perl sont des marques de leurs propriétaires.

## Composants tiers

Icônes de fichiers : [seti-ui](https://github.com/jesseweed/seti-ui) (MIT). Aperçu Markdown : [marked](https://github.com/markedjs/marked) (MIT) et [DOMPurify](https://github.com/cure53/DOMPurify) (Apache 2.0 ou MPL 2.0).

Triskell est distribué sous licence MIT : voir [LICENSE](https://github.com/svandecappelle/Triskell/blob/main/LICENSE). Les composants qu'il embarque gardent la leur.
