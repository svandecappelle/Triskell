---
title: "Aperçu Markdown"
description: "Voir un fichier Markdown mis en forme à côté de son texte, pendant la frappe."
---

# Aperçu Markdown

**Ctrl+Maj+M**, le bouton au bout de la barre d'onglets ou **Affichage > Aperçu Markdown** montre le fichier mis en forme de l'autre côté de l'éditeur. Le même raccourci le referme ; depuis l'aperçu, il revient au texte.

- L'aperçu suit la frappe, même sans enregistrer, ainsi que le thème et la taille du texte de l'éditeur. Il revient avec la session.
- Titres, listes, cases à cocher, tableaux, citations, code coloré, liens, images et HTML simple, comme sur GitHub. Les notes de bas de page, les encadrés `[!NOTE]`, les formules et les schémas Mermaid restent en texte.
- **Images** : celles du projet s'affichent (10 Mo au plus), aussi dans un dossier ouvert par SSH. Celles du web ne sont pas téléchargées : un repère prend leur place, et un clic les ouvre dans le navigateur.
- **Liens** : le web s'ouvre dans le navigateur, un autre fichier Markdown dans l'aperçu, le reste dans l'éditeur. Un lien qui sort du projet n'est pas suivi.
- Rien de ce que contient le fichier ne s'exécute : scripts, styles, formulaires et cadres sont retirés.
