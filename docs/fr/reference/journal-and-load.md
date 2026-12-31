---
title: "Journal des erreurs et charge"
description: "Retrouver les erreurs affichées par Triskell et suivre le processeur et la mémoire qu'il utilise."
---

# Journal des erreurs et charge

## Journal des erreurs

L'onglet **Journal** du panneau du bas garde les messages d'erreur affichés par Triskell, y compris après un redémarrage : date, dossier ouvert, et nombre de fois si la même erreur se répète. Le nombre entre parenthèses est celui des erreurs arrivées depuis votre dernier passage. On y trouve aussi les défauts internes de Triskell, avec leur détail, utile pour les signaler.

Les 200 dernières erreurs sont gardées sur le poste, rien n'est envoyé. Avant de copier le journal pour quelqu'un, relisez-le : un message peut citer un chemin ou une adresse. La sortie des tâches et des tests reste dans leur terminal.

## Charge de Triskell

La barre d'état montre le processeur et la mémoire utilisés par Triskell et par tout ce qu'il a lancé : serveurs de langage, terminaux, tests, débogueur. Dossier ouvert en SSH, un second résumé donne ceux de l'agent sur le serveur. Dans une fenêtre étroite, seule l'icône reste.

Un clic (ou **Affichage > Charge de Triskell**) l'ouvre en bas de la barre latérale, où elle reste pendant le travail. Sa hauteur se règle à la souris, et l'affichage choisi revient au lancement suivant.

- **Barres** : processeur et mémoire de chaque programme, puis la mémoire disponible sur la machine.
- **Historique** : les quinze dernières minutes, poste et serveur. La souris, ou les flèches du clavier, montrent les valeurs d'un instant et les programmes qui pesaient le plus. L'historique repart de zéro à chaque lancement.

100 % de processeur correspond à un cœur entier. La mémoire est celle propre à chaque programme, sans les bibliothèques partagées.
