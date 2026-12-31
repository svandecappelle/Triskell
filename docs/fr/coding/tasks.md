---
title: "Tâches du projet"
description: "Lancer make, un script ou un linter depuis Triskell, et ajouter ses propres tâches."
---

# Tâches du projet

**Ctrl+Maj+B** liste ce que le projet sait faire ; la dernière tâche lancée vient en tête. Les fichiers modifiés sont enregistrés avant.

- **Trouvées toutes seules**, à la racine : cibles du `Makefile` (avec leur commentaire `##`), scripts de `package.json`, fichiers exécutables de la racine et de `bin`, `script`, `scripts`, puis `go build`, `go vet`, golangci-lint, ruff et perlcritic s'ils sont installés.
- **Ajoutées par vous**, dans les réglages. `command` est lue par `/bin/sh` (sous Windows, celui de Git, sinon PowerShell) ; globaux ou du projet. La liste du projet, si elle n'est pas vide, remplace la liste globale :

```json
{
  "tasks": [
    { "name": "Serveur de dev", "command": "go run ./cmd/api --dev", "cwd": "${workspace}", "env": { "PORT": "8080" } }
  ]
}
```

Chaque tâche a son terminal, avec son résultat et des boutons pour la relancer ou l'arrêter.
Dans tous les terminaux, un emplacement comme `main.go:12:3`, `File "app.py", line 3` ou `at lib/Calc.pm line 5` s'ouvre d'un clic (Ctrl+clic dans un programme qui utilise la souris).
