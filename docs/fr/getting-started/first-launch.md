---
title: "Premier lancement"
description: "Faire confiance à un dossier, installer les outils de langage et savoir ce que Triskell offre pour Go, Python et Perl."
---

# Premier lancement

## Ouvrir un dossier

**Ctrl+O** ouvre un dossier du poste, **Ctrl+Maj+R** un [dossier distant](../remote/ssh.md).

Serveurs de langage, Git, tests et débogueur peuvent exécuter du code du projet (`perl -c` lance les blocs `BEGIN`).
Une requête d'un fichier `.http` ou `.hurl` peut envoyer des fichiers du projet et des variables d'environnement.
Triskell demande donc l'accord à la première ouverture d'un dossier ; sinon il se limite à l'édition.

## Installer les outils de langage

Ouvrez la vue **Outils de langage** (icône outils) pour installer ce qui manque.
Tout va dans `~/.local/share/triskell/tools`, ou `%LOCALAPPDATA%\triskell\tools` sous Windows. `GOPROXY` et `pip.conf` du poste sont respectés.

## Ce que Triskell offre par langage

| | Go | Python | Perl |
|---|---|---|---|
| Erreurs de syntaxe, références introuvables | intégré (`go list`), ou gopls* | basedpyright (intégré), ruff* | PerlNavigator (intégré), `perl -c` |
| Complétion | intégrée (`go/types`), ou gopls* | basedpyright (intégré) | PerlNavigator (intégré) |
| Définition, références, survol | intégrés (`go/types`), ou gopls* | basedpyright (intégré) | PerlNavigator (intégré), références intégrées |
| Implémentation, type, hiérarchie des appels | gopls* | basedpyright (intégré) | |
| Renommage | intégré, vérifié avant d'être appliqué, ou gopls* | basedpyright (intégré) | intégré, vérifié avant d'être appliqué |
| Aide sur les paramètres | intégrée, ou gopls* | basedpyright (intégré) | PerlNavigator (intégré) |
| Imports ajoutés et triés | intégré, ou gopls* | basedpyright (intégré), ruff* | |
| Remarques de style et erreurs probables | golangci-lint* | ruff* | perlcritic (paquet système) |
| Mise en forme | `gofmt`, ou gopls* | ruff* | perltidy (paquet système) |
| Débogage | Delve* | debugpy* | intégré, au-dessus de `perl -d` |
| Tests | `go test` | pytest (dans le projet) | `prove` |

\* à installer depuis la vue Outils de langage.
