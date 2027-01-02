---
title: "Réglages"
description: "Les fichiers de réglages globaux et du projet, et toutes leurs clés."
---

# Réglages

Deux fichiers, avec les mêmes clés :

- **globaux**, pour tous les projets : `~/.config/triskell/settings.json`, ou `%APPDATA%\triskell\settings.json` sous Windows (Ctrl+,) ;
- **du projet**, à partager avec l'équipe dans Git : `.triskell/settings.json`.

Les réglages du projet ne comptent que si vous avez [fait confiance](../getting-started/first-launch.md) à son dossier.

## Priorité

Ce que le projet redéfinit l'emporte ; le reste vient des réglages globaux. Les objets (`tools`, `lsp`, `testCommands`, `themes`…) se complètent clé par clé ; les listes (`launch`, `tasks`, `perlInclude`) se remplacent en entier. Une liste `launch` ou `tasks` vide ne redéfinit rien, et `null` annule une clé globale de `testCommands`.

## Exemple

```json
{
  "formatOnSave": true,
  "perlInclude": ["lib", "local/lib/perl5"],
  "tools": { "python": "${workspace}/.venv/bin/python" },
  "launch": [
    { "name": "API", "language": "go", "program": "cmd/api", "args": ["--dev"], "env": { "PORT": "8080" } }
  ]
}
```

## Toutes les clés

| Clé | Par défaut | Rôle |
|---|---|---|
| `fontSize` | `14` | taille du texte |
| `tabSize` | `4` | largeur d'une tabulation ; le [`.editorconfig`](../editor/files-and-tabs.md#indentation-et-fins-de-ligne) du projet passe avant |
| `language` | `"auto"` | [langue de l'interface](#langue-de-linterface) : `auto`, `fr` ou `en` ; réglages globaux seulement |
| `theme` | `"auto"` | `auto` (clair ou sombre, comme le système), un thème intégré ou une clé de `themes` : voir [Thèmes](themes.md) |
| `themes` | `{}` | vos thèmes |
| `keymap` | `"default"` | `default`, `neovim` ou `emacs` : voir [Neovim et Emacs](../editor/neovim-emacs.md) |
| `formatOnSave` | `false` | mettre en forme à l'enregistrement |
| `updates` | `true` | chercher les nouvelles versions ; réglages globaux seulement |
| `shell` | `""` | shell des terminaux du poste (`bash`, `pwsh`, ou un chemin) ; vide, celui du compte, ou PowerShell sous Windows |
| `tools` | `{}` | chemins des outils |
| `lsp` | voir plus bas | réglages transmis aux serveurs de langage |
| `perlInclude` | `["lib", "local/lib/perl5"]` | dossiers de modules Perl |
| `launch` | `[]` | configurations de lancement : voir [Débogage](../coding/debugging.md) |
| `tasks` | `[]` | vos tâches : voir [Tâches du projet](../coding/tasks.md) |
| `testCommands` | `{}` | commandes de test par langage : voir [Commandes de test personnalisées](../testing/custom-commands.md) |
| `testTemplates` | `{}` | modèles proposés par l'assistant des commandes de test |
| `httpVariables` | `{}` | variables des [requêtes HTTP](../tools/http-requests.md) |
| `containers` | `""` | programme des [conteneurs](../tools/containers.md) ; vide, Docker, ou Podman s'il est seul installé |
| `databases` | `{}` | commandes `psql` des [bases hors conteneur](../tools/database.md) |

### Langue de l'interface

**Affichage > Langue de l'interface…** écrit ce réglage pour vous. Dans le fichier :

```json
{ "language": "en" }
```

`auto` choisit le français si la langue ou les formats régionaux du système sont français, et l'anglais sinon. La langue est prise au démarrage : après un changement, Triskell propose de redémarrer, et vos onglets et textes non enregistrés reviennent. Le reste suit : messages du serveur SSH, vérifications, code Go généré, dates et nombres.

Les menus de l'éditeur qui viennent de Monaco, et les messages des outils extérieurs (Git, pytest, basedpyright…), gardent leur langue.

### Outils

`tools` accepte `go`, `gopls`, `dlv`, `golangci-lint`, `python`, `ruff`, `debugpy`, `perl`, `prove`, `perltidy` et `perlcritic`. `~/` et `${workspace}` y sont compris. Sous Windows, écrivez les chemins avec `/` (`C:/projet`), ou `\\` en JSON.

Sans réglage, `.venv` ou `venv` à la racine du projet est utilisé pour Python.

### Serveurs de langage

À l'ouverture d'un projet, seuls démarrent les serveurs des langages dont il contient des fichiers. Les autres attendent qu'on ouvre un de leurs fichiers.
Pour en redémarrer un, cliquez sur son nom dans la barre d'état. La commande **Redémarrer ou démarrer un serveur de langage…** (Ctrl+Maj+P) montre aussi ceux qui attendent, et **Tout redémarrer**.

`lsp` a une partie par serveur. Par défaut :

```json
"lsp": {
  "basedpyright": { "analysis": { "typeCheckingMode": "standard", "autoImportCompletions": true, "diagnosticMode": "openFilesOnly" } },
  "gopls": { "staticcheck": true, "usePlaceholders": true, "completeUnimported": true,
    "hints": { "parameterNames": true, "assignVariableTypes": true, "rangeVariableTypes": true, "constantValues": true } }
}
```

Pour `golangci-lint`, voir [Problèmes](../coding/problems.md).
