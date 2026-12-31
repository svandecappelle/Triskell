---
title: "Conteneurs Docker et Podman"
description: "Journaux, terminal, redémarrage et ports des conteneurs, sur le poste ou sur le serveur."
---

# Conteneurs Docker et Podman

L'onglet **Docker** du panneau du bas (ou **Navigation > Conteneurs Docker**) liste les conteneurs du poste, ou du serveur du dossier distant, et se relit toutes les 2 secondes. Ceux du dossier ouvert viennent en premier : lancés par son `docker compose`, ou dont le nom contient celui du dossier.

- **Journaux** : un clic sur un conteneur affiche ses 1 000 dernières lignes puis suit la suite. Les `fichier.go:12` y sont cliquables. Après un redémarrage, ou si des tests recréent un conteneur du même nom, le suivi reprend tout seul et les lignes précédentes restent. **Heures** ajoute celle de chaque ligne.
- **Actions** : démarrer, arrêter, redémarrer, ouvrir un terminal dans le conteneur. Arrêter ou redémarrer un conteneur qui ne vient pas du dossier demande une confirmation.
- **Ports** : un clic sur un port donne son adresse. Dossier ouvert en SSH, il est d'abord redirigé vers le poste, même s'il n'est pas publié.
- **Podman** : il est employé tout seul s'il est installé sans Docker. Sinon, `"containers": "podman"` dans les réglages le choisit. La valeur est une commande avec ses options, par exemple `"sudo -n podman"` ou `"docker --context autre"`. Sans `root`, l'adresse d'un conteneur Podman n'est pas joignable : seuls ses ports publiés s'ouvrent.
- Dossier ouvert en SSH, `containers` et `databases` se lisent dans les réglages du projet ou dans ceux du serveur (`~/.config/triskell/settings.json`), pas dans ceux du poste.
- Avec Docker, votre compte doit être dans le groupe `docker`. Triskell ne supprime aucun conteneur et ne lit pas leurs variables d'environnement.
- Fermer un terminal quitte le shell du conteneur. Si un programme y tourne encore, ou si Triskell est fermé avant, Docker le laisse tourner jusqu'à l'arrêt du conteneur.
