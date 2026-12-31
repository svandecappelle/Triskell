---
title: "Dossier distant par SSH"
description: "Ouvrir un dossier d'un serveur : fichiers, langages, tests et débogueur tournent sur place."
---

# Dossier distant par SSH

**Ctrl+Maj+R** (ou **Fichier > Ouvrir un dossier distant**) : choisissez un serveur, puis un dossier. Au lancement : `triskell ssh://utilisateur@machine/chemin`.

- **Tout tourne sur le serveur** : fichiers, recherche, Git, serveurs de langage, terminaux, tâches, tests et débogueur. Go, Python et Perl sont donc ceux du serveur ; ce qui manque s'installe là-bas depuis la vue Outils de langage.
- **La connexion passe par le `ssh` du poste** : `~/.ssh/config`, agent de clés et rebonds (`ProxyJump`) fonctionnent. Mot de passe, phrase secrète et empreinte du serveur sont demandés dans une fenêtre ; Triskell ne les enregistre pas.
- **Première connexion** : Triskell s'installe dans `~/.cache/triskell` sur le serveur (environ 170 Mo), sans droits particuliers ni accès à internet. Il envoie environ 50 Mo, ou 6 Mo si Node.js 22 ou plus récent est déjà là. Les copies des versions précédentes, inutilisées depuis un jour, sont effacées à la connexion, sauf si une autre fenêtre s'en sert encore.
- **Connexion perdue** : un bandeau propose de se reconnecter. Le texte non enregistré est gardé sur le poste ; les terminaux et les programmes en cours sont arrêtés.
- **Ports** : le bouton **Ports** de la barre d'état (ou **Fichier > Ports du serveur**) rend un service du serveur joignable sur `localhost`, avec le même numéro s'il est libre. La liste montre les ports ouverts du serveur ; `172.18.0.2:8080` atteint une autre machine ou un conteneur vus de lui. Dans un terminal, cliquer sur `http://localhost:8080` redirige le port et ouvre le navigateur.
  - Seul votre poste y a accès, mais tous ses programmes aussi. Les redirections reviennent après une reconnexion et s'arrêtent avec Triskell.
- **Réglages** : ceux du poste s'appliquent, sauf `tools`, lu dans `~/.config/triskell/settings.json` du serveur. Les réglages du projet comptent comme d'habitude.
- **Git** : les envois utilisent les clés du serveur, ou celles du poste avec `ForwardAgent yes`.

## Voir aussi

- [Configurer la connexion SSH](ssh-setup.md) : clé, nom du serveur et rebond.
- [Limites connues](../reference/limitations.md) : serveurs pris en charge.
