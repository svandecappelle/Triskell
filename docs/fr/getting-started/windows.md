---
title: "Triskell sous Windows"
description: "Outils à installer, terminaux, chemins et particularités de Triskell sous Windows."
---

# Triskell sous Windows

Triskell fonctionne sur Windows 10 ou 11 en 64 bits. WSL n'est pas nécessaire. Pour l'installer, voir [Installer Triskell](installation.md).

## Outils à installer

À installer selon vos besoins : Go, Python (python.org), Strawberry Perl, et **[Git pour Windows](https://gitforwindows.org)**, recommandé même sans Git : son `sh` lit les tâches et les commandes de test, qui s'écrivent alors comme sous Linux. Sans lui, c'est PowerShell qui les lit.

## Ce qui change par rapport à Linux

- **Terminaux** : PowerShell 7 s'il est installé, sinon celui de Windows. `"shell": "C:/Program Files/Git/bin/bash.exe"` dans les réglages choisit Git Bash ; `cmd` n'est pas pris en charge.
- **Réglages globaux** : `%APPDATA%\triskell\settings.json`. Outils installés par Triskell : `%LOCALAPPDATA%\triskell\tools`.
- **Chemins** dans les réglages : avec `/` (`C:/projet`), ou `\\` en JSON.
- **SSH** : avec le « Client OpenSSH » de Windows (Fonctionnalités facultatives), version 8.4 ou plus récente, donc Windows 11 ou une mise à jour. Il ne partage pas ses connexions : chaque terminal et chaque port redirigé ouvre la sienne. Mot de passe et phrase secrète sont gardés en mémoire jusqu'à la déconnexion ; un code à usage unique est redemandé.
- **Débogueur Perl** : pas de pause en cours d'exécution, seulement des points d'arrêt.

## Depuis les sources

Dans PowerShell, avec Node.js :

```powershell
npm install
npx install-electron
npm start                # ou : npm start -- C:\chemin\du\projet
npm run dist             # installateur et .zip dans release\
```
