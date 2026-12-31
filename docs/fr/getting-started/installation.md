---
title: "Installer Triskell"
description: "Installer Triskell sous Linux et Windows avec un paquet, ou le lancer depuis les sources."
---

# Installer Triskell

Triskell fonctionne sous Linux et sous Windows 10 ou 11, en 64 bits. macOS n'est pas pris en charge.

## Avec un paquet

Les paquets sont dans la page [Releases](https://github.com/svandecappelle/Triskell/releases/latest) du projet.

| Système | Fichier | Installation |
|---|---|---|
| Debian, Ubuntu | `triskell_<version>_amd64.deb` | `sudo apt install ./triskell_<version>_amd64.deb` |
| Autres Linux | `Triskell-<version>.AppImage` | rendre le fichier exécutable (`chmod +x`), puis le lancer |
| Windows | `Triskell-<version>-win-x64.exe` | lancer l'installateur |
| Windows, sans installation | `Triskell-<version>-win-x64.zip` | extraire, puis lancer `Triskell.exe` |

Les paquets ne sont pas signés : Windows peut afficher un avertissement au premier lancement.

L'AppImage n'apparaît pas d'elle-même dans le menu des applications : voir [Mises à jour](updates.md).

## Depuis les sources

Il faut Git et Node.js.

```sh
git clone https://github.com/svandecappelle/Triskell.git
cd Triskell
npm install
npx install-electron     # télécharge le binaire Electron
npm run setup:sandbox    # Ubuntu 24.04+ seulement, une fois : active le bac à sable (sudo)
npm start                # ou : npm start -- /chemin/du/projet
```

Sous Linux, sans accès à sudo : `npm run start:no-sandbox`. Chromium perd alors son isolation ; à réserver aux projets de confiance.

Sous Windows, les mêmes commandes se lancent dans PowerShell, sans `setup:sandbox`.

## Et ensuite

- [Triskell sous Windows](windows.md) : ce qui change par rapport à Linux.
- [Triskell dans WSL](wsl.md).
- [Premier lancement](first-launch.md) : installer les outils de chaque langage.
