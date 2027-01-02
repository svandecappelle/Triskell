---
title: "Limites connues"
description: "Ce que Triskell ne sait pas encore faire, langage par langage et outil par outil."
---

# Limites connues

- Tâches : les fichiers inclus par un `Makefile` (`include`) ne sont pas lus ; un chemin avec des espaces n'est cliquable que dans une trace Python.
- macOS n'est pas pris en charge.
- Encodages : UTF-8, et Windows-1252 avec Latin-1. Un fichier dans un autre encodage (Latin-2, Shift-JIS…) s'ouvre avec de mauvais caractères ; l'enregistrer n'abîme pas le reste, le convertir en UTF-8, si. L'UTF-16 est refusé.
- Git : un fichier pas encore suivi s'indexe en entier, pas ligne par ligne.
- Requêtes HTTP : pas d'environnements (`http-client.env.json`), de scripts `{% … %}` ni de proxy. Reprendre une valeur d'une réponse, ou accepter un certificat auto-signé ou d'entreprise, demande un fichier `.hurl`.
- Fichiers `.hurl` : ni `xpath`, ni `certificate`, ni options de proxy, de certificat client ou de sortie ; `repeat` non plus.
- SSH : serveurs Linux seulement. Sans Node.js 22 sur place, il faut un x86-64 avec glibc 2.28 ou plus récent (Debian 10, RHEL 8, Ubuntu 20.04). Pas de redirection de port automatique : utiliser le bouton **Ports** ou, sous Linux, `LocalForward` dans `~/.ssh/config`.
- Perl : les expressions s'évaluent dans la fonction en haut de la pile ; un point d'arrêt ajouté pendant l'exécution prend effet à l'arrêt suivant ; un programme qui installe son propre `$SIG{__DIE__}` ne s'arrête plus sur les exceptions ; pas de lecture de l'entrée standard en débogage.
- Go sans gopls : ni implémentation, ni type, ni hiérarchie des appels, ni indications dans le code ; corrections rapides limitées aux imports ; les paquets d'une dépendance absente du poste ne sont pas proposés ; un paquet ne se renomme pas ; les fichiers réservés à une autre plateforme sont signalés, pas modifiés.
- Perl, références et renommage : le code est lu, pas exécuté. Un appel sur un objet de classe inconnue ou un nom fabriqué à l'exécution est signalé, à vérifier. Un paquet ou un attribut `has` ne se renomme pas.
