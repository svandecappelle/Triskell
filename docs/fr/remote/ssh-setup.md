---
title: "Configurer la connexion SSH"
description: "Créer une clé, nommer un serveur dans ~/.ssh/config et passer par un rebond, depuis Linux ou Windows."
---

# Configurer la connexion SSH

Côté serveur : Linux, un accès SSH, et rien d'autre à installer dans la plupart des cas (voir [Limites connues](../reference/limitations.md)). Côté poste, un mot de passe suffit : saisissez `utilisateur@machine`, ou `utilisateur@machine:2222` si le port n'est pas 22. Une clé et un nom dans `~/.ssh/config` évitent de tout retaper.

Dans les exemples, remplacez `moi`, `dev.example.com` et `2222` par les vôtres.

## Depuis Linux

1. Installez le client s'il manque : `sudo apt install openssh-client`.
2. Créez une clé, si vous n'en avez pas déjà une, et envoyez-la au serveur :

   ```sh
   ssh-keygen -t ed25519
   ssh-copy-id -p 2222 moi@dev.example.com
   ```

3. Donnez un nom au serveur dans `~/.ssh/config` (voir [Nommer le serveur](#nommer-le-serveur)), puis limitez ses droits : `chmod 600 ~/.ssh/config`.
4. Facultatif, pour ne pas ressaisir la phrase secrète à chaque connexion : `ssh-add ~/.ssh/id_ed25519`.

Dans WSL, suivez ces mêmes étapes : Triskell y lit le `~/.ssh` de WSL, pas celui de Windows.

## Depuis Windows

Dans PowerShell.

1. Vérifiez la version avec `ssh -V` : il faut 8.4 ou plus récent. Si `ssh` est introuvable, ajoutez « Client OpenSSH » dans **Paramètres > Système > Fonctionnalités facultatives**.
2. Créez une clé, si vous n'en avez pas déjà une, et envoyez-la au serveur (`ssh-copy-id` n'existe pas sous Windows) :

   ```powershell
   ssh-keygen -t ed25519
   Get-Content $HOME\.ssh\id_ed25519.pub | ssh -p 2222 moi@dev.example.com "umask 077; mkdir -p ~/.ssh; tr -d '\r' >> ~/.ssh/authorized_keys"
   ```

3. Donnez un nom au serveur dans `C:\Users\<vous>\.ssh\config`, sans extension `.txt` (voir [Nommer le serveur](#nommer-le-serveur)). La première commande crée le fichier ; s'il existe déjà, elle affiche une erreur sans y toucher :

   ```powershell
   New-Item $HOME\.ssh\config
   notepad $HOME\.ssh\config
   ```

4. Facultatif, pour ne pas ressaisir la phrase secrète à chaque connexion : activez l'agent de clés, une seule fois, dans un PowerShell **administrateur** :

   ```powershell
   Set-Service ssh-agent -StartupType Automatic
   Start-Service ssh-agent
   ```

   Puis, dans un PowerShell ordinaire : `ssh-add $HOME\.ssh\id_ed25519`.

Sous Windows, Triskell ignore les `LocalForward` de ce fichier : employez le bouton **Ports**.

## Nommer le serveur

Le fichier `~/.ssh/config` est le même sous Linux et Windows ; `~` y désigne votre dossier personnel dans les deux cas.

```
Host serveur-dev
    HostName dev.example.com
    User moi
    Port 2222
    IdentityFile ~/.ssh/id_ed25519

# Machine joignable seulement en passant par la première
Host interne
    HostName 10.0.0.12
    User moi
    ProxyJump serveur-dev
```

Essayez d'abord dans un terminal : `ssh serveur-dev`. Si la connexion s'ouvre, le nom marche aussi dans Triskell : **Ctrl+Maj+R** le propose dans la liste, et `triskell ssh://serveur-dev/home/moi/projet` ouvre le dossier directement.

À la première connexion, l'empreinte du serveur est affichée : comparez-la à celle que donne son administrateur avant d'accepter.
