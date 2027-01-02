# Suivi de Triskell

Idées et travaux à venir. Cocher en terminant, avec le commit ; ajouter les nouvelles idées à la fin de leur partie. *À trancher* : idée notée, pas encore décidée.

## Au quotidien

- [x] **1. Lancer et déboguer un test depuis le code** : boutons au-dessus de chaque test, avec son dernier résultat.
- [x] **2. Chercher un symbole dans tout le projet** : aller à une fonction ou à un type sans connaître son fichier.
- [ ] **3. Relancer les tests à l’enregistrement** : seulement ceux du fichier ou du paquet modifié. *Mis de côté.*
- [x] **4. Tâches du projet** : lancer `make`, un linter ou un script depuis la palette, avec les erreurs cliquables.
- [x] **11. Dossier distant par SSH** : ouvrir un dossier d'un serveur, avec langages, terminal, Git, tests et débogueur sur place.
- [x] **12. Relancer seulement les tests en échec**.
- [x] **13. Redirection de ports en SSH** : ouvrir dans le navigateur local un service lancé sur le serveur.
- [x] **14. Nettoyer les anciennes copies de Triskell sur les serveurs** (`~/.cache/triskell`).
- [x] **15. Vue SQL** : tables et données de la base PostgreSQL des tests, suivies pendant qu'ils tournent.
  - [x] structure des tables et ligne liée, filtres sur une valeur, lignes changées par un test, export CSV et JSON
  - [x] saisie sur plusieurs lignes avec noms proposés et historique, requêtes d'un fichier `.sql`
- [x] **16. Assistant des commandes de test** : remplir les commandes de lancement, de débogage et de couverture à partir de modèles, et dire avant de lancer si c'est votre commande ou le lanceur intégré qui servira.
- [x] **17. Vue Docker** : conteneurs du poste ou du serveur, journaux, terminal, redémarrage, redirection de port.
- [x] **35. Podman et accès à psql au choix** : programme des conteneurs, et commandes `psql` pour les bases hors conteneur.
  - [ ] essai avec un vrai Podman
- [x] **28. Plusieurs dossiers ouverts ensemble** (espace de travail), au même endroit : poste, ou même serveur SSH.
  - [x] étape 1 : ajouter et retirer un dossier, explorateur, édition, recherche, Ctrl+P, symboles, reprise de session
  - [x] étape 2 : Git avec un dépôt par dossier (vue, marge, blame, historique)
  - [x] étape 3 : complétion, Problèmes, tests, tâches, terminal, débogage et réglages de chaque projet ; serveurs de langage lancés au premier fichier ouvert
  - [ ] plus tard, si besoin : mélanger dossiers du poste et dossiers SSH
- [x] **18. Requêtes HTTP** : appels écrits dans un fichier `.http`, réponse affichée à côté.
  - [x] fichiers `.hurl` : appels enchaînés, valeurs reprises d'une réponse à l'autre, vérifications
  - [ ] plus tard, si besoin : environnements (dev, recette) à choisir dans une liste ; `xpath` dans les `.hurl`
- [x] **22. Charge de Triskell** : processeur et mémoire, sur le poste et sur le serveur SSH, en barres ou sur quinze minutes.
- [ ] **23. Historique local des fichiers** : retrouver une version enregistrée plus tôt, même sans commit.
- [ ] **24. Lecteur de journaux** : suivre un fichier, local ou distant, avec filtre par niveau et JSON mis en forme ; servirait aussi aux journaux des conteneurs.
- [ ] **25. Extraits de code** : personnels, ou partagés dans le projet.
- [x] **36. Aperçu Markdown** : fichier mis en forme à côté du texte, suivi pendant la frappe.
- [x] **38. Fichiers Latin-1 et Windows-1252** : ouverts et enregistrés dans leur encodage, y compris pour la recherche, Git et le renommage Perl.
- [ ] **39. Débogage : s’attacher à un programme déjà lancé**, par exemple un service dans un conteneur ou sur le serveur SSH.
- [x] **40. Débogage : points d’arrêt plus riches** : message sans arrêt, arrêt au N-ième passage, arrêt sur exception au choix.
- [x] **41. `.editorconfig`** : indentation et fins de ligne demandées par le projet.
  - [ ] plus tard, si besoin : `charset`, espaces en fin de ligne et dernière ligne
- [x] **43. Mettre en forme la sélection seulement**, pour ne pas reformater un vieux fichier en entier.
  - [ ] essai avec un vrai perltidy
- [x] **57. Plan du fichier** : fonctions et types en arbre, et chemin du curseur au-dessus du code.
- [x] **58. Marque-pages** : ils suivent leur ligne et reviennent à la réouverture du dossier.
- [x] **59. Liste des TODO et FIXME** du projet, sans ceux des dépendances.
- [x] **60. Indications dans le code** : noms des paramètres et types déduits, en Python, et en Go avec gopls.
- [x] **61. Mémoire : serveurs de langage selon le projet**, lancés seulement si leur langage s'y trouve, et redémarrés un par un à volonté.
- [ ] **45. Vue SQL : SQLite et MySQL**, en plus de PostgreSQL.
- [ ] **49. Docker Compose** : services du projet, même pas encore créés ; tout lancer, arrêter ou reconstruire. Arrêter ferait un `stop`, jamais un `down`, qui supprime les conteneurs. *À trancher.*
- [ ] **50. État des conteneurs** : santé, mémoire et processeur, raison d'un arrêt (code de sortie, manque de mémoire). *À trancher, avec le 49.*
- [ ] **51. Fichiers d'un conteneur** : les parcourir, en lecture seule. *À trancher.*
- [x] **56. Éditeur de thème** : créer, modifier, dupliquer et supprimer ses thèmes à l'écran, avec aperçu immédiat et couleurs peu lisibles signalées.

## Par langage

- [x] **5. Perl** : trouver les références et renommer (PerlNavigator ne le propose pas).
- [x] **6. Go sans gopls** : aide sur les paramètres pendant la frappe, ajout automatique des imports.
- [x] **19. golangci-lint dans « Problèmes »**, avec la configuration du projet.
- [x] **20. Générer du Go** : squelette de test d'une fonction, méthodes manquantes d'une interface.
- [ ] **21. Extraire une fonction ou une variable** à partir d'une sélection. *Délicat sans gopls.*
- [ ] **26. Profilage Go** : lancer un test ou un benchmark avec `pprof`, et voir le temps passé en marge du code.
- [x] **27. Hiérarchie des appels** : qui appelle une fonction, et ce qu'elle appelle, en arbre : avec gopls, et en Python.
- [x] **42. Aller à l’implémentation ou au type**, surtout pour les interfaces Go : avec gopls, et en Python.
  - [ ] essai avec un vrai gopls
  - [ ] plus tard, si besoin : sans gopls
- [ ] **44. Dépendances du projet** : créer un `.venv`, lancer `go mod tidy` ou installer un `cpanfile` depuis Triskell.

## Git et équipe

- [x] **7. Conflits en trois volets** : votre version, l'autre et le résultat côte à côte.
- [ ] **8. Pull requests** : lister, relire, commenter et voir la CI. *Il faut choisir le service (GitHub, GitLab…) et un accès pour tester.*
- [x] **33. Git : débloquer au lieu d'afficher une erreur** : remiser le temps de changer de branche ou de récupérer, récupérer puis envoyer après un envoi refusé, double-clic pour changer de branche.
- [x] **29. Git : préparer un commit plus vite** : sélection de plusieurs fichiers, indexer quelques lignes d'un bloc, modifier dans la comparaison, passer au fichier modifié suivant.
- [x] **30. Git : vue plus lisible** : bouton « Synchroniser ↓2 ↑3 », fichiers en arbre ou en liste avec le nombre de lignes, actions toujours visibles sur la ligne choisie.
- [x] **31. Git : s'y retrouver dans l'historique** : recherche par message, auteur ou identifiant ; comparer deux commits ou deux branches.
- [x] **34. État Git dans l'explorateur** : lettre et couleur des fichiers modifiés, point sur les dossiers qui en contiennent, éléments ignorés en gris.
- [ ] **32. Git : se rattraper** : annuler la dernière action, réorganiser les commits non envoyés. *Délicat : réécrit l'historique.*
  - [ ] retrouver un commit ou une branche perdus (`reflog`), sans rien réécrire : peut se faire en premier. *À trancher.*
- [ ] **52. Git : étiquettes (tags)** : créer, envoyer, comparer deux versions. *À trancher.*
- [ ] **53. Git : remiser seulement les fichiers choisis**. *À trancher.*
- [ ] **54. Git : plusieurs branches ouvertes à la fois** (`worktree`), pour relire une branche sans toucher au travail en cours. *À trancher.*
- [ ] **55. Git : historique d'une fonction ou des lignes choisies**. *À trancher.*

## Avant de diffuser à l'équipe

- [ ] **9. CI et mises à jour** :
  - [x] avis, téléchargement et installation depuis Triskell
  - [x] adresse des versions : page Releases du dépôt `Triskell`, avec la connexion de `gh`
  - [x] publier la première version (type `actuel`)
  - [x] CI : tests, paquets Linux et Windows, version en un clic, en brouillon (`.github/workflows/version.yml`)
  - [x] premier passage de la CI, puis corriger les tests unitaires sous Windows
  - [x] essai de la mise à jour avec l'installateur Windows
  - [ ] essai de la mise à jour du `.deb` avec un vrai mot de passe
- [ ] **10. Essais en conditions réelles**, jamais faits jusqu'ici :
  - [ ] installation du `.deb`
  - [x] gopls
  - [x] Delve (tout le débogage Go en dépend)
  - [x] vrai Windows : fenêtre et installateur, terminaux (PowerShell, Git Bash), charge, corbeille, Delve, SSH avec le client OpenSSH de Windows
  - [x] SSH vers un vrai serveur : latence, rebond, mot de passe, code à usage unique
  - [ ] raccourcis sur un clavier AZERTY : Ctrl+`*`, Ctrl+1, Ctrl+2
- [x] **37. Tests à chaque pull request** : types et tests sous Linux, tests unitaires sous Windows (`.github/workflows/tests.yml`).
- [ ] **46. Signer l’installateur Windows**, pour éviter l’avertissement au premier lancement. *Un certificat est souvent payant.*
- [ ] **47. Publier sur winget**, et peut-être sur Flathub.
- [x] **48. `package.json`** : site de documentation et adresse GitHub à la place de `example.invalid`.

## Déjà fait

- Éditeur Go, Python et Perl : erreurs, complétion, navigation, mise en forme, débogage, tests, terminal.
- Thèmes, icônes de fichiers et zoom par zone.
- Go sans gopls : définition, références, renommage.
- Git : blocs, historique, branches, conflits, remises, marques dans la marge et auteur des lignes.
- Reprise de session.
- Remplacement dans le projet.
- Éditeur partagé en deux.
- Couverture des tests.
- Boutons au-dessus des tests.
- Recherche de symboles dans le projet.
- Perl : références et renommage.
- Go sans gopls : aide sur les paramètres, imports.
- Tâches du projet, et emplacements cliquables dans les terminaux.
- Dossier distant par SSH.
- Dossiers et fichiers récents dans le menu Fichier.
- Commande de test personnalisée par langage ; en Go, aussi pour déboguer et mesurer la couverture, conteneur compris.
- Journal des erreurs, gardé d'un lancement à l'autre.
- Raccourcis Neovim ou Emacs au choix.
- Réglages globaux, y compris les commandes de test, que chaque projet peut redéfinir.
- Windows sans WSL.
- Un secret, à trouver.
