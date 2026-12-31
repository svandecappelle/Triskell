---
title: "Fichiers et onglets"
description: "Créer un fichier, retrouver les récents, partager l'éditeur, choisir le langage d'un fichier et reprendre sa session."
---

# Fichiers et onglets

## Nouveau fichier

**Ctrl+N**, un double-clic dans le vide de la barre d'onglets, ou l'explorateur ouvrent aussitôt un onglet « Nouveau fichier » où écrire. Le nom n'est demandé qu'à l'enregistrement (Ctrl+S) : un chemin dans le projet, dont les dossiers manquants sont créés. Un fichier existant n'est jamais écrasé.

D'ici là, le texte est gardé dans la session, hors du projet, et revient après une fermeture ou un arrêt brutal. Lancer une tâche ou un test n'enregistre que les fichiers qui ont déjà un nom. Couleurs, complétion et erreurs arrivent avec l'extension du fichier, donc après l'enregistrement.

## Dossiers et fichiers récents

Menu **Fichier**, « Dossiers récents » et « Fichiers récents », y compris ceux des serveurs SSH. Un fichier d'un autre dossier ouvre d'abord ce dossier ; le texte non enregistré de l'ancien est gardé avec sa session.

## Éditeur partagé

- **Ctrl+`\`** (ou Ctrl+`*`) montre le fichier des deux côtés ; Ctrl+1 et Ctrl+2 passent d'un côté à l'autre.
- Clic droit dans le code > **Afficher dans l'explorateur** : retrouve le fichier dans l'arbre, même si la barre latérale est masquée ou ses dossiers repliés. Aussi dans la palette.
- Un onglet se glisse d'un côté à l'autre, ou sur la moitié droite de l'éditeur pour le partager. Le clic droit sur un onglet ou un fichier propose aussi « de l'autre côté ».
- Un fichier ouvert des deux côtés reste le même : texte, annulation et enregistrement sont communs. Un côté sans onglet se referme.
- Le clic droit sur un onglet propose aussi de fermer tous les onglets, tous sauf celui-ci, ceux de gauche ou ceux de droite, du même côté de l'éditeur. S'il reste du texte non enregistré, une seule question est posée pour tous ; **Annuler** n'en ferme aucun.

## Langage d'un fichier

Triskell devine le langage d'après le nom du fichier, ou sa première ligne (`#!/usr/bin/perl`). Pour en choisir un autre, cliquez sur son nom dans la barre d'état, ou **Édition > Langage du fichier…**.

- Les couleurs, la complétion et les erreurs changent aussitôt. En Go, Python et Perl, exécuter, déboguer et poser des points d'arrêt suivent aussi ce choix.
- Le choix vaut pour ce fichier seul et revient avec la session du dossier. **Détection automatique** l'annule.

## Reprise de session

En rouvrant un dossier, vous retrouvez ses onglets, la position du curseur, les points d'arrêt et le texte non enregistré, même après un arrêt brutal.
Sans dossier indiqué au lancement, le dernier dossier approuvé est rouvert.
Les sessions sont dans `~/.config/Triskell/sessions`, lisibles par vous seul.
