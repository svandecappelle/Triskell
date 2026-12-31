---
title: "Mises à jour"
description: "Comment Triskell cherche, télécharge et installe ses nouvelles versions, et comment l'ajouter au menu des applications."
---

# Mises à jour

Triskell cherche une nouvelle version peu après son lancement, puis toutes les six heures. S'il en trouve une, son numéro apparaît dans la barre d'état : cliquez dessus pour lire les nouveautés, télécharger, puis **Redémarrer et mettre à jour**. Rien n'est téléchargé ni installé sans votre accord, et les onglets et textes non enregistrés reviennent au redémarrage. **Aide > Rechercher une mise à jour…** répond tout de suite, même pour une version ignorée. **Aide > À propos de Triskell** donne la version installée.

## Selon l'installation

| Installation | Mise à jour |
|---|---|
| AppImage | le fichier est remplacé sur place, en gardant son nom ; son dossier doit être modifiable |
| `.deb` | installée par `apt-get`, après le mot de passe administrateur (`pkexec`) |
| Installateur Windows | Triskell se ferme, l'installateur affiche une barre animée pendant la copie, qui peut durer plusieurs minutes, puis Triskell se rouvre tout seul ; Windows demande une autorisation si Triskell est installé pour tous les utilisateurs |
| `.zip` Windows, ou cas où le remplacement est impossible | lien vers la page de téléchargement |
| Depuis les sources | aucune : `git pull`, puis `npm start` |

## AppImage : menu des applications

L'AppImage n'apparaît pas d'elle-même dans le menu des applications, et son fichier garde une icône générique. **Aide > Ajouter Triskell au menu des applications** l'y met, sans `sudo` : lancé de là, Triskell a son icône dans le dock et peut y être épinglé. L'entrée suit l'AppImage si vous la déplacez ou la renommez, dès que vous relancez celle-ci. **Aide > Retirer Triskell du menu des applications** efface les deux fichiers créés, `applications/triskell.desktop` et `icons/triskell.png` dans `~/.local/share`.

## Accès aux versions

Les versions viennent de la page [Releases](https://github.com/svandecappelle/Triskell/releases) du projet, qui est publique : aucun compte n'est nécessaire.

Si vous utilisez un paquet construit pour un dépôt **privé**, installez [`gh`](https://cli.github.com), l'outil de GitHub, puis lancez une fois `gh auth login` avec un compte qui y a accès. Triskell demande alors à `gh` son jeton à chaque recherche ; il ne l'enregistre pas et ne l'envoie qu'à GitHub.

## Ne plus chercher de mise à jour

Ajoutez `"updates": false` aux [réglages globaux](../reference/settings.md) ; ceux d'un projet n'y changent rien.
