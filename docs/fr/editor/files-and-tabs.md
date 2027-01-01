---
title: "Fichiers et onglets"
description: "Créer un fichier, retrouver les récents, partager l'éditeur, choisir le langage et l'encodage d'un fichier et reprendre sa session."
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

## Indentation et fins de ligne

Triskell devine l'indentation d'après le texte du fichier, avec `tabSize` des [réglages](../reference/settings.md) par défaut, et garde ses fins de ligne. Un fichier [`.editorconfig`](https://editorconfig.org) dans le projet passe avant :

```ini
root = true

[*]
indent_style = space
indent_size = 4
end_of_line = lf

[*.{pl,pm}]
indent_size = 2
```

- Clés suivies : `indent_style`, `indent_size`, `tab_width` et `end_of_line` (`lf` ou `crlf`). Les autres, comme `charset` ou `trim_trailing_whitespace`, sont ignorées.
- **Fins de ligne** : ouvrir un fichier n'y change rien. L'enregistrer convertit toutes ses lignes si elles diffèrent de ce qui est demandé.
- **Go** garde ses tabulations, comme `gofmt` ; seule leur largeur à l'écran suit.
- Les fichiers `.editorconfig` des dossiers au-dessus comptent aussi, jusqu'à celui qui porte `root = true`. Une modification vaut aussitôt pour les fichiers ouverts, si elle a lieu dans un dossier ouvert.
- **Mettre en forme** emploie ruff, perltidy ou gofmt, qui ont leur propre configuration.
- **Mettre en forme la sélection** (Ctrl+K puis Ctrl+F, ou clic droit) laisse le reste du fichier tel quel ; sans sélection, seule la ligne du curseur compte. Ce qui va ensemble n'est pas coupé : toucher un import Go mal rangé trie les imports voisins, et ruff traite des instructions entières.

## Encodage d'un fichier

Un fichier s'ouvre en UTF-8 ou, s'il n'en est pas, en Windows-1252, qui contient Latin-1 (ISO-8859-1). Il s'enregistre dans le même encodage, et ce que vous n'avez pas touché reste identique à l'octet près. La recherche, le remplacement, Git et le renommage Perl suivent.

- La barre d'état affiche **Windows-1252** pour un tel fichier, et rien pour UTF-8.
- **Changer d'encodage** : cliquez sur ce nom, ou **Édition > Encodage du fichier…**. Le fichier est enregistré aussitôt dans l'encodage choisi.
- **Caractère absent de Windows-1252** (`→`, un emoji…) : à l'enregistrement, Triskell propose de passer le fichier en UTF-8, ou d'annuler.
- Un fichier sans aucun accent est le même dans les deux encodages : Triskell le tient pour de l'UTF-8. Dans un projet en Latin-1, choisissez Windows-1252 avant d'y écrire un premier accent.

## Reprise de session

En rouvrant un dossier, vous retrouvez ses onglets, la position du curseur, les points d'arrêt et le texte non enregistré, même après un arrêt brutal.
Sans dossier indiqué au lancement, le dernier dossier approuvé est rouvert.
Les sessions sont dans `~/.config/Triskell/sessions`, lisibles par vous seul.
