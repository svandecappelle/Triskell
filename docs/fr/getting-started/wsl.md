---
title: "Triskell dans WSL"
description: "Lancer ou installer Triskell dans WSL 2, avec la fenêtre affichée par WSLg."
---

# Triskell dans WSL

Il faut WSL 2, sur Windows 11 ou un Windows 10 à jour (`wsl --update` dans PowerShell, puis `wsl -l -v` pour vérifier la version) : la fenêtre s'affiche dans Windows grâce à WSLg. *Étapes pas encore essayées.*

Dans Ubuntu 24.04 (sur 22.04 : `libgtk-3-0` et `libasound2`), avec Node.js installé dans WSL, pas celui de Windows :

```sh
sudo apt update
sudo apt install -y git build-essential python3 libnss3 libgtk-3-0t64 libasound2t64 libgbm1 xdg-utils
```

Copiez le projet dans WSL, sans `node_modules`, par exemple dans `~/triskell`, puis suivez les étapes « Depuis les sources » de la page [Installer Triskell](installation.md). Évitez `/mnt/c` : c'est lent, les changements de fichiers y sont mal détectés et le bac à sable ne peut pas s'y activer.

Pour installer Triskell dans WSL : `npm run dist`, puis `sudo apt install ./release/triskell_<version>_amd64.deb`. Pour la vue Docker, activez l'intégration WSL dans Docker Desktop.
