<p align="center">
  <img src="build/icon.svg" alt="Logo de Triskell : trois spirales reliées, une pour Go, une pour Python, une pour Perl" width="160" height="160">
</p>

<h1 align="center">Triskell</h1>

<p align="center"><strong>Go, Python et Perl dans un seul IDE de bureau, pour Linux et Windows.</strong></p>

Un service en Go, des scripts en Python, un socle en Perl que personne n'a réécrit : beaucoup de projets mêlent ces langages, et Perl est souvent le moins bien outillé des trois. Triskell leur donne la même place : complétion, navigation, renommage, tests et débogage, avec les mêmes raccourcis. D'où son nom et son logo, trois spirales reliées en un seul signe.

- **Prêt à l'emploi** : la complétion et la navigation sont intégrées pour les trois langages, sans greffon à choisir. Les outils facultatifs (gopls, ruff, Delve…) s'installent depuis l'application.
- **Du code au commit** : tests et couverture au-dessus du code, tâches du projet, historique Git et conflits en trois volets.
- **L'environnement autour du code** : journaux des conteneurs Docker ou Podman, et tables PostgreSQL qui se mettent à jour pendant qu'un test tourne.
- **À distance comme sur le poste** : ouvrez un dossier par SSH, et les outils, les tests et le débogueur tournent sur le serveur.
- **Rien dans votre dos** : le code d'un projet n'est pas exécuté sans votre accord, les mises à jour non plus ne s'installent pas seules, et le journal des erreurs reste sur votre poste.

Triskell est un logiciel libre, sous licence MIT, construit avec Electron et Monaco, l'éditeur de VS Code.

## Démarrer

```sh
npm install
npx install-electron     # télécharge le binaire Electron
npm run setup:sandbox    # Ubuntu 24.04+ seulement, une fois : active le bac à sable (sudo)
npm start                # ou : npm start -- /chemin/du/projet
```

Sous Linux, sans accès à sudo : `npm run start:no-sandbox`. Chromium perd alors son isolation ; à réserver aux projets de confiance.

### Sous Windows

Les mêmes commandes, dans PowerShell (sans `setup:sandbox`), sur Windows 10 ou 11 en 64 bits avec Node.js. WSL n'est pas nécessaire.

```powershell
npm install
npx install-electron
npm start                # ou : npm start -- C:\chemin\du\projet
npm run dist             # installateur et .zip dans release\
```

À installer selon vos besoins : Go, Python (python.org), Strawberry Perl, et **[Git pour Windows](https://gitforwindows.org)**, recommandé même sans Git : son `sh` lit les tâches et les commandes de test, qui s'écrivent alors comme sous Linux. Sans lui, c'est PowerShell qui les lit.

- **Terminaux** : PowerShell 7 s'il est installé, sinon celui de Windows. `"shell": "C:/Program Files/Git/bin/bash.exe"` dans les réglages choisit Git Bash ; `cmd` n'est pas pris en charge.
- **Réglages globaux** : `%APPDATA%\triskell\settings.json`. Outils installés par Triskell : `%LOCALAPPDATA%\triskell\tools`.
- **Chemins** dans les réglages : avec `/` (`C:/projet`), ou `\\` en JSON.
- **SSH** : avec le « Client OpenSSH » de Windows (Fonctionnalités facultatives), version 8.4 ou plus récente, donc Windows 11 ou une mise à jour. Il ne partage pas ses connexions : chaque terminal et chaque port redirigé ouvre la sienne. Mot de passe et phrase secrète sont gardés en mémoire jusqu'à la déconnexion ; un code à usage unique est redemandé.
- **Débogueur Perl** : pas de pause en cours d'exécution, seulement des points d'arrêt.

### Avec WSL

Il faut WSL 2, sur Windows 11 ou un Windows 10 à jour (`wsl --update` dans PowerShell, puis `wsl -l -v` pour vérifier la version) : la fenêtre s'affiche dans Windows grâce à WSLg. *Étapes pas encore essayées.*

Dans Ubuntu 24.04 (sur 22.04 : `libgtk-3-0` et `libasound2`), avec Node.js installé dans WSL, pas celui de Windows :

```sh
sudo apt update
sudo apt install -y git build-essential python3 libnss3 libgtk-3-0t64 libasound2t64 libgbm1 xdg-utils
```

Copiez le projet dans WSL, sans `node_modules`, par exemple dans `~/triskell`, puis suivez les étapes ci-dessus. Évitez `/mnt/c` : c'est lent, les changements de fichiers y sont mal détectés et le bac à sable ne peut pas s'y activer.

Pour installer Triskell dans WSL : `npm run dist`, puis `sudo apt install ./release/triskell_0.2.0_amd64.deb`. Pour la vue Docker, activez l'intégration WSL dans Docker Desktop.

### Premier lancement

Au premier lancement, ouvrez la vue **Outils de langage** (icône outils) pour installer ce qui manque.
Tout va dans `~/.local/share/triskell/tools`. `GOPROXY` et `pip.conf` du poste sont respectés.

| | Go | Python | Perl |
|---|---|---|---|
| Erreurs de syntaxe, références introuvables | intégré (`go list`), ou gopls* | basedpyright (intégré), ruff* | PerlNavigator (intégré), `perl -c` |
| Complétion | intégrée (`go/types`), ou gopls* | basedpyright (intégré) | PerlNavigator (intégré) |
| Définition, références, survol | intégrés (`go/types`), ou gopls* | basedpyright (intégré) | PerlNavigator (intégré), références intégrées |
| Renommage | intégré, vérifié avant d'être appliqué, ou gopls* | basedpyright (intégré) | intégré, vérifié avant d'être appliqué |
| Aide sur les paramètres | intégrée, ou gopls* | basedpyright (intégré) | PerlNavigator (intégré) |
| Imports ajoutés et triés | intégré, ou gopls* | basedpyright (intégré), ruff* | |
| Remarques de style et erreurs probables | golangci-lint* | ruff* | perlcritic (paquet système) |
| Mise en forme | `gofmt`, ou gopls* | ruff* | perltidy (paquet système) |
| Débogage | Delve* | debugpy* | intégré, au-dessus de `perl -d` |
| Tests | `go test` | pytest (dans le projet) | `prove` |

\* à installer depuis la vue Outils de langage.

## Mises à jour

Triskell cherche une nouvelle version peu après son lancement, puis toutes les six heures. S'il en trouve une, son numéro apparaît dans la barre d'état : cliquez dessus pour lire les nouveautés, télécharger, puis **Redémarrer et mettre à jour**. Rien n'est téléchargé ni installé sans votre accord, et les onglets et textes non enregistrés reviennent au redémarrage. **Aide > Rechercher une mise à jour…** répond tout de suite, même pour une version ignorée. **Aide > À propos de Triskell** donne la version installée.

| Installation | Mise à jour |
|---|---|
| AppImage | le fichier est remplacé sur place, en gardant son nom ; son dossier doit être modifiable |
| `.deb` | installée par `apt-get`, après le mot de passe administrateur (`pkexec`) |
| Installateur Windows | *pas encore essayée* |
| `.zip` Windows, ou cas où le remplacement est impossible | lien vers la page de téléchargement |
| Depuis les sources | aucune : `git pull`, puis `npm start` |

L'AppImage n'apparaît pas d'elle-même dans le menu des applications, et son fichier garde une icône générique. **Aide > Ajouter Triskell au menu des applications** l'y met, sans `sudo` : lancé de là, Triskell a son icône dans le dock et peut y être épinglé. L'entrée suit l'AppImage si vous la déplacez ou la renommez, dès que vous relancez celle-ci. **Aide > Retirer Triskell du menu des applications** efface les deux fichiers créés, `applications/triskell.desktop` et `icons/triskell.png` dans `~/.local/share`.

Si le dépôt des versions est **privé**, installez [`gh`](https://cli.github.com), l'outil de GitHub, puis lancez une fois `gh auth login` avec un compte qui y a accès. Triskell demande alors à `gh` son jeton à chaque recherche ; il ne l'enregistre pas et ne l'envoie qu'à GitHub.

Pour ne plus chercher : `"updates": false` dans les réglages globaux ; ceux d'un projet n'y changent rien. Les versions viennent de GitHub : voir [Développer](#développer).

## Raccourcis

| | |
|---|---|
| Ctrl+O / Ctrl+Maj+R | ouvrir un dossier / un dossier distant (SSH) |
| Ctrl+P / Ctrl+Maj+P | aller au fichier / toutes les commandes |
| Ctrl+T / Ctrl+Maj+O | aller à un symbole du projet / du fichier |
| Ctrl+Maj+F / Ctrl+Maj+H | rechercher / remplacer dans le projet |
| F12, Maj+F12, F2 | définition, références, renommer |
| Maj+Alt+O / Ctrl+. | organiser les imports / corrections rapides |
| Ctrl+F5 / F5 | exécuter / déboguer le fichier actif |
| Ctrl+Maj+B | lancer une tâche du projet |
| Ctrl+Maj+M | aperçu Markdown |
| Ctrl+Entrée | dans un fichier `.http`, envoyer la requête sous le curseur ; dans un fichier `.hurl`, lancer les appels jusqu'à lui |
| Ctrl+F10 | lancer le test sous le curseur |
| F9, F10, F11, Maj+F11 | point d'arrêt, pas à pas, entrer, sortir |
| Ctrl+`+`, Ctrl+`-`, Ctrl+0, Ctrl+molette | taille du texte de la zone active : éditeur, barre latérale (arbre des fichiers) ou panneau inférieur (terminal). La molette agit sur la zone survolée |
| Clic sur un numéro de ligne, ou à sa gauche | point d'arrêt (aussi : F9 ou clic droit dans le code) |
| Maj+clic à gauche du numéro | point d'arrêt conditionnel |

### Neovim et Emacs

**Affichage > Raccourcis clavier** (ou le nom du mode dans la barre d'état) choisit entre les raccourcis par défaut, Neovim et Emacs. Le choix s'applique aussitôt et s'enregistre dans les réglages globaux (`"keymap": "default"`, `"neovim"` ou `"emacs"`).
Il vaut pour le texte des fichiers. Ailleurs (arbre, terminal, comparaisons), les raccourcis ne changent pas ; dans les listes, Ctrl+N, Ctrl+P et Ctrl+G fonctionnent aussi.

**Neovim** est une émulation de Vim ([monaco-vim](https://github.com/brijeshb42/monaco-vim)) : ni `init.lua`, ni greffons.

| | |
|---|---|
| `:w` `:q` `:q!` `:wq` `:qa` `:e fichier` `:vs` `:only` `:bn` `:ls` | enregistrer, fermer l'onglet, ouvrir, partager, onglets |
| `gd` `grr` `gri` `grn` `gra` `K` `gO` | définition, références, implémentations, renommer, corrections, aide, symboles |
| `]d` `[d` / `]c` `[c` | problème / modification Git suivants et précédents |
| `gcc`, `gc` (visuel) / `"+y`, `"+p` | commenter / presse-papiers du système |
| Ctrl+O, Ctrl+I / Ctrl+W puis `v` `h` `l` `w` `c` `o` | revenir, avancer, d'un fichier à l'autre / côtés de l'éditeur |

Seuls Ctrl+O et Ctrl+W sont repris à Triskell (et Ctrl+N, Ctrl+P en insertion, pour la complétion) : Ctrl+P et Ctrl+S gardent leur rôle.

**Emacs** couvre l'essentiel ; `M-` est la touche Alt.

| | |
|---|---|
| `C-x C-s` `C-x s` `C-x C-f` `C-x b` `C-x k` | enregistrer, tout enregistrer, aller au fichier, changer d'onglet, fermer |
| `C-x 2` ou `C-x 3`, `C-x o` `C-x 1` `C-x 0` | partager, changer de côté, garder celui-ci, le refermer |
| `C-SPC` `C-w` `M-w` `C-k` `C-y` `M-y` | marque, couper, copier, couper la fin de ligne, coller, texte précédent |
| `C-s` `C-r` `M-%` | rechercher (Entrée s'arrête, `C-g` revient au départ), remplacer |
| `M-.` `M-,` `M-?` `M-g g` `M-g n` `M-;` `M-/` | définition, retour, références, ligne, problème suivant, commenter, compléter |
| `M-x` / `C-u 8` ou `M-8` / `C-g` | toutes les commandes / argument numérique / abandonner |

Ctrl+X y est un préfixe et Ctrl+V descend d'une page : pour couper et coller, `C-w` et `C-y`. Ctrl+C copie toujours.

## Dossiers et fichiers récents

Menu **Fichier**, « Dossiers récents » et « Fichiers récents », y compris ceux des serveurs SSH. Un fichier d'un autre dossier ouvre d'abord ce dossier ; le texte non enregistré de l'ancien est gardé avec sa session.

## Plusieurs dossiers

**Fichier > Ajouter un dossier à l'espace de travail** (ou l'icône de l'explorateur) ouvre un projet de plus à côté du premier, sans rien fermer. Le clic droit sur un dossier ajouté permet de le retirer : ses fichiers restent sur le disque.

- Explorateur, édition, recherche et remplacement, Ctrl+P et Ctrl+T couvrent tous les dossiers ; les chemins commencent alors par le nom du dossier.
- **Git** : la vue a une partie par dépôt, avec sa branche, son message de commit et ses boutons. Marge, blame et historique suivent le fichier affiché ; la barre d'état et les commandes de la palette agissent sur son dépôt. Deux dossiers d'un même dépôt partagent la même partie.
- **Chaque projet garde ses outils** : serveurs de langage, `.venv`, tests, tâches, configurations de lancement et `.triskell/settings.json`. Exécution, débogage, nouveau terminal, outils de langage et « Réglages du projet » concernent le projet du fichier affiché ; les listes de tests, de tâches et de lancements réunissent tous les projets.
- Les serveurs de langage d'un dossier ajouté démarrent à l'ouverture d'un premier fichier de ce langage : ses problèmes apparaissent à ce moment-là. La barre d'état montre ceux du projet affiché.
- « Tout lancer » passe les projets l'un après l'autre. Renommer un symbole ne change que les fichiers de son projet.
- Le premier est le dossier **principal** : son thème, ses raccourcis et sa taille de texte valent pour toute la fenêtre.
- L'ensemble revient en rouvrant le dossier principal, au lancement ou depuis les dossiers récents. Un dossier disparu reste affiché « introuvable ».
- Tous doivent être sur le poste, ou sur le même serveur SSH. Un dossier ne peut pas en contenir un autre.
- La confiance est demandée pour chaque dossier. Pour revenir sur un refus, retirez-le puis ajoutez-le à nouveau.

## Aller à un symbole

**Ctrl+T** cherche une fonction, un type, une classe, une constante ou un paquet par son nom (`readall`), quelques lettres (`sh` pour `ServeurHttp`) ou avec son conteneur (`Calc.add`, `Calc::add`).
La liste vient du texte des fichiers, y compris non enregistré : aucun serveur de langage n'est nécessaire. Les dépendances (`vendor`, `site-packages`, `local/lib/perl5`) et les fichiers ignorés par Git sont écartés.

## Langage d'un fichier

Triskell devine le langage d'après le nom du fichier, ou sa première ligne (`#!/usr/bin/perl`). Pour en choisir un autre, cliquez sur son nom dans la barre d'état, ou **Édition > Langage du fichier…**.

- Les couleurs, la complétion et les erreurs changent aussitôt. En Go, Python et Perl, exécuter, déboguer et poser des points d'arrêt suivent aussi ce choix.
- Le choix vaut pour ce fichier seul et revient avec la session du dossier. **Détection automatique** l'annule.

## Éditeur partagé

- **Ctrl+`\`** (ou Ctrl+`*`) montre le fichier des deux côtés ; Ctrl+1 et Ctrl+2 passent d'un côté à l'autre.
- Clic droit dans le code > **Afficher dans l'explorateur** : retrouve le fichier dans l'arbre, même si la barre latérale est masquée ou ses dossiers repliés. Aussi dans la palette.
- Un onglet se glisse d'un côté à l'autre, ou sur la moitié droite de l'éditeur pour le partager. Le clic droit sur un onglet ou un fichier propose aussi « de l'autre côté ».
- Un fichier ouvert des deux côtés reste le même : texte, annulation et enregistrement sont communs. Un côté sans onglet se referme.
- Le clic droit sur un onglet propose aussi de fermer tous les onglets, tous sauf celui-ci, ceux de gauche ou ceux de droite, du même côté de l'éditeur. S'il reste du texte non enregistré, une seule question est posée pour tous ; **Annuler** n'en ferme aucun.

## Aperçu Markdown

**Ctrl+Maj+M**, le bouton au bout de la barre d'onglets ou **Affichage > Aperçu Markdown** montre le fichier mis en forme de l'autre côté de l'éditeur. Le même raccourci le referme ; depuis l'aperçu, il revient au texte.

- L'aperçu suit la frappe, même sans enregistrer, ainsi que le thème et la taille du texte de l'éditeur. Il revient avec la session.
- Titres, listes, cases à cocher, tableaux, citations, code coloré, liens, images et HTML simple, comme sur GitHub. Les notes de bas de page, les encadrés `[!NOTE]`, les formules et les schémas Mermaid restent en texte.
- **Images** : celles du projet s'affichent (10 Mo au plus), aussi dans un dossier ouvert par SSH. Celles du web ne sont pas téléchargées : un repère prend leur place, et un clic les ouvre dans le navigateur.
- **Liens** : le web s'ouvre dans le navigateur, un autre fichier Markdown dans l'aperçu, le reste dans l'éditeur. Un lien qui sort du projet n'est pas suivi.
- Rien de ce que contient le fichier ne s'exécute : scripts, styles, formulaires et cadres sont retirés.

## Requêtes HTTP

Un fichier `.http` ou `.rest` contient des appels, séparés par `###`. **Envoyer**, au-dessus de chacun, ou **Ctrl+Entrée** l'envoie ; la réponse s'affiche de l'autre côté de l'éditeur, dans un onglet que la suivante réutilise. Le format est celui de l'extension REST Client de VS Code et des IDE JetBrains.

```http
@base = http://localhost:8080

### Lister les articles
GET {{base}}/articles
    ?page=2
    &tri=date
Authorization: Bearer {{$processEnv API_TOKEN}}

### En créer un
POST {{base}}/articles
Content-Type: application/json

{ "id": "{{$uuid}}", "titre": "Essai" }
```

- **Réponse** : statut, durée, taille, contenu coloré (JSON aligné, sans changer un nombre), en-têtes reçus et envoyés. Les 5 premiers Mo sont montrés ; un contenu binaire ne l'est pas.
- **Variables** : `@nom = valeur` vaut pour tout le fichier. Triskell calcule `{{$uuid}}`, `{{$timestamp}}`, `{{$isoTimestamp}}` et `{{$randomInt 1 100}}`. `{{$processEnv NOM}}` lit une variable d'environnement : un jeton n'a pas à être écrit dans le dépôt.
- **Fichiers** : une ligne `< ./photo.png` dans le contenu y met ce fichier, aussi dans un envoi `multipart/form-data`. Il doit être dans un dossier ouvert.
- **Redirections** : elles sont suivies, sans donner `Authorization` ni `Cookie` à un autre site. `# @no-redirect` avant la requête montre la redirection elle-même.
- **Sans délai maximal** : le service peut être arrêté sur un point d'arrêt. **Annuler** coupe la connexion et garde ce qui est arrivé.
- **Dossier distant** : la requête part du serveur. `localhost` y désigne donc le serveur, sans port à rediriger.

### Appels enchaînés

Un fichier `.hurl` suit le format de [Hurl](https://hurl.dev) : chaque appel peut reprendre une valeur d'une réponse précédente, et vérifier la sienne. Rien n'est à installer, et `hurl --test` lance le même fichier dans une CI.

```hurl
POST {{base}}/connexion
{ "nom": "essai", "mot_de_passe": "{{mot_de_passe}}" }
HTTP 200
[Captures]
jeton: jsonpath "$.jeton" redact

GET {{base}}/articles
Authorization: Bearer {{jeton}}
HTTP 200
[Asserts]
jsonpath "$.articles" count > 0
header "Content-Type" contains "json"
```

- **Lancer** : **Tout lancer**, au-dessus du premier appel, ou **Lancer jusqu'ici** et **Ctrl+Entrée**, qui partent du début du fichier et s'arrêtent à l'appel choisi. Le premier échec arrête la suite.
- **Réponse** : la liste des appels est en haut du volet ; un clic montre sa réponse, ses en-têtes et ses **Vérifications**, avec ce qui a été reçu. Un clic sur une vérification mène à sa ligne. `redact` masque une valeur retenue, mais pas la réponse d'où elle vient.
- **Cookies** : gardés d'un appel à l'autre, oubliés à la fin du lancement.
- **Variables** : celles de `[Captures]`, de `variable: nom=valeur` dans `[Options]`, du réglage `httpVariables`, ou de l'environnement (`HURL_VARIABLE_mot_de_passe`), pour ce qui ne doit pas être écrit dans le dépôt.
- **Options** : `location` (les redirections ne sont pas suivies sans elle), `max-redirs`, `retry`, `retry-interval`, `delay`, `max-time`, `skip`, `user`, `header`, `insecure` (certificat auto-signé).
- Ce que Triskell ne sait pas lire est refusé avec son numéro de ligne, avant tout envoi.

Le réglage `httpVariables` vaut aussi pour les fichiers `.http`, où `@nom = valeur` passe avant lui :

```json
"httpVariables": { "base": "http://localhost:8080" }
```

## Dossier distant par SSH

**Ctrl+Maj+R** (ou **Fichier > Ouvrir un dossier distant**) : choisissez un serveur, puis un dossier. Au lancement : `triskell ssh://utilisateur@machine/chemin`.

- **Tout tourne sur le serveur** : fichiers, recherche, Git, serveurs de langage, terminaux, tâches, tests et débogueur. Go, Python et Perl sont donc ceux du serveur ; ce qui manque s'installe là-bas depuis la vue Outils de langage.
- **La connexion passe par le `ssh` du poste** : `~/.ssh/config`, agent de clés et rebonds (`ProxyJump`) fonctionnent. Mot de passe, phrase secrète et empreinte du serveur sont demandés dans une fenêtre ; Triskell ne les enregistre pas.
- **Première connexion** : Triskell s'installe dans `~/.cache/triskell` sur le serveur (environ 170 Mo), sans droits particuliers ni accès à internet. Il envoie environ 50 Mo, ou 6 Mo si Node.js 22 ou plus récent est déjà là. Les copies des versions précédentes, inutilisées depuis un jour, sont effacées à la connexion, sauf si une autre fenêtre s'en sert encore.
- **Connexion perdue** : un bandeau propose de se reconnecter. Le texte non enregistré est gardé sur le poste ; les terminaux et les programmes en cours sont arrêtés.
- **Ports** : le bouton **Ports** de la barre d'état (ou **Fichier > Ports du serveur**) rend un service du serveur joignable sur `localhost`, avec le même numéro s'il est libre. La liste montre les ports ouverts du serveur ; `172.18.0.2:8080` atteint une autre machine ou un conteneur vus de lui. Dans un terminal, cliquer sur `http://localhost:8080` redirige le port et ouvre le navigateur.
  - Seul votre poste y a accès, mais tous ses programmes aussi. Les redirections reviennent après une reconnexion et s'arrêtent avec Triskell.
- **Réglages** : ceux du poste s'appliquent, sauf `tools`, lu dans `~/.config/triskell/settings.json` du serveur. Les réglages du projet comptent comme d'habitude.
- **Git** : les envois utilisent les clés du serveur, ou celles du poste avec `ForwardAgent yes`.

### Configurer la connexion

Côté serveur : Linux, un accès SSH, et rien d'autre à installer dans la plupart des cas (voir [Limites connues](#limites-connues)). Côté poste, un mot de passe suffit : saisissez `utilisateur@machine`, ou `utilisateur@machine:2222` si le port n'est pas 22. Une clé et un nom dans `~/.ssh/config` évitent de tout retaper.

Dans les exemples, remplacez `moi`, `dev.example.com` et `2222` par les vôtres.

#### Depuis Linux

1. Installez le client s'il manque : `sudo apt install openssh-client`.
2. Créez une clé, si vous n'en avez pas déjà une, et envoyez-la au serveur :

   ```sh
   ssh-keygen -t ed25519
   ssh-copy-id -p 2222 moi@dev.example.com
   ```

3. Donnez un nom au serveur dans `~/.ssh/config` (voir [le fichier](#le-fichier-sshconfig)), puis limitez ses droits : `chmod 600 ~/.ssh/config`.
4. Facultatif, pour ne pas ressaisir la phrase secrète à chaque connexion : `ssh-add ~/.ssh/id_ed25519`.

Dans WSL, suivez ces mêmes étapes : Triskell y lit le `~/.ssh` de WSL, pas celui de Windows.

#### Depuis Windows

Dans PowerShell.

1. Vérifiez la version avec `ssh -V` : il faut 8.4 ou plus récent. Si `ssh` est introuvable, ajoutez « Client OpenSSH » dans **Paramètres > Système > Fonctionnalités facultatives**.
2. Créez une clé, si vous n'en avez pas déjà une, et envoyez-la au serveur (`ssh-copy-id` n'existe pas sous Windows) :

   ```powershell
   ssh-keygen -t ed25519
   Get-Content $HOME\.ssh\id_ed25519.pub | ssh -p 2222 moi@dev.example.com "umask 077; mkdir -p ~/.ssh; tr -d '\r' >> ~/.ssh/authorized_keys"
   ```

3. Donnez un nom au serveur dans `C:\Users\<vous>\.ssh\config`, sans extension `.txt` (voir [le fichier](#le-fichier-sshconfig)). La première commande crée le fichier ; s'il existe déjà, elle affiche une erreur sans y toucher :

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

#### Le fichier `~/.ssh/config`

Le même sous Linux et Windows ; `~` y désigne votre dossier personnel dans les deux cas.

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

## Générer du Go

Au clic droit, avec **Ctrl+.** sur la ligne de la déclaration, dans le menu Exécution ou dans la palette. Avec ou sans gopls.

- **Générer un test de la fonction** : une table de cas à remplir, dans le `_test.go` du fichier. Les tests suivent l'usage du paquet (`package p` ou `package p_test`) ; ce qui est privé va dans `_internal_test.go` si l'usage est `p_test`. Un test qui existe déjà est ouvert, jamais réécrit.
- **Implémenter une interface** : placez le curseur sur un type, choisissez l'interface, et les méthodes manquantes sont ajoutées après les siennes, avec les imports. Sont proposées celles du projet, des paquets importés par le fichier et des paquets courants (`io`, `net/http`, `sort`…). Pour une autre, importez d'abord son paquet.
- Sur l'erreur « does not implement », **Ctrl+.** ajoute directement les méthodes.

Un nouveau fichier de test est écrit sur le disque ; un fichier existant est modifié dans l'éditeur, à vous de l'enregistrer.

## Problèmes

Le panneau **Problèmes** montre pour Go les erreurs de tout le projet, fichiers fermés compris, à l'ouverture du dossier puis après chaque enregistrement ou changement sur le disque.
Python et Perl ne sont vérifiés que dans les fichiers ouverts. Pour tout le projet en Python, au prix d'une analyse plus lourde : `"lsp": { "basedpyright": { "analysis": { "diagnosticMode": "workspace" } } }`.

Triskell ne télécharge aucune dépendance Go de lui-même. S'il en manque, il propose de les télécharger ; la commande est aussi dans la palette, « Go : télécharger les dépendances ». Elle lance `go mod download` dans un terminal, avec votre `GOPROXY` : un proxy d'entreprise peut demander le VPN.

Si `go` est introuvable, Triskell l'indique ; donnez son chemin avec `"tools": { "go": "/chemin/vers/go" }`.

### golangci-lint

S'il est installé (version 2.1 au moins), ses remarques s'ajoutent à **Problèmes**, avec la configuration du projet (`.golangci.yml`). Il vérifie tous les modules à l'ouverture, puis après chaque enregistrement, avec une priorité basse. Par SSH, c'est celui du serveur qui travaille.

- Pendant l'analyse, son icône tourne dans la barre d'état ; ensuite, la bulle donne l'heure et la durée.
- **Ctrl+.** sur une remarque propose la correction du linter quand il en a une. Rien n'est modifié sans vous, même avec `fix: true` dans la configuration.
- Tant que le projet ne compile pas, golangci-lint ne dit rien d'autre : les remarques précédentes restent affichées.
- « golangci-lint : trop ancien pour votre version de Go » : il doit être compilé avec un Go au moins aussi récent que celui du projet. Mettez-le à jour, ou installez-le depuis la vue **Outils de langage**.
- Autres options : `"lsp": { "golangci-lint": { "args": ["--config=ci/golangci.yml"] } }`. Pour l'arrêter : `"lsp": { "golangci-lint": false }`.

## Base de données des tests

L'onglet **SQL** du panneau du bas (ou **Navigation > Base de données**) montre les tables et le contenu d'une base PostgreSQL lancée dans Docker, sur le poste ou sur le serveur du dossier distant. Il se relit toutes les 2 secondes : on voit les données changer pendant un test, ou à un point d'arrêt.

- **Conteneur** : celui du dossier ouvert est choisi tout seul dès qu'il démarre, s'il vient de son `docker compose` ou si son nom contient celui du dossier (`postgres_blog`, `blog-db-1`). Les autres se choisissent dans la liste, comme en cas de doute. Triskell emploie le `psql` du conteneur et ses variables `POSTGRES_USER` et `POSTGRES_PASSWORD` : aucun port ni mot de passe à donner.
- **Contenu** : 200 lignes par page, tri par clic sur un en-tête, valeur entière (JSON mis en forme) par clic sur une case.
- **Requête** : une à la fois, lancée par Ctrl+Entrée, 1 000 lignes et 10 secondes au plus. La vue est en lecture seule ; pour modifier la base, le bouton terminal ouvre `psql`.
- **Transactions** : ce qu'un test écrit dans une transaction n'est visible qu'après son `COMMIT`. La vue signale les transactions en cours, et les tables verrouillées.
- Si la relecture gêne un test sensible aux verrous, décochez **Suivre** ou changez d'onglet.

Pour une base hors conteneur, ou un conteneur où l'utilisateur n'est pas celui de `POSTGRES_USER`, donnez la commande `psql` dans les réglages, globaux ou du projet :

```json
"databases": {
  "Locale": "psql -h localhost -p 5432 -U moi",
  "Caisse": "podman exec -i caisse-db psql -U app"
}
```

- Triskell ajoute lui-même la base et ses options, et garde la vue en lecture seule. Une adresse `postgresql://…` n'est pas acceptée : employez `-h`, `-p` et `-U`.
- Le mot de passe se met dans `~/.pgpass`, jamais dans les réglages.
- La commande est lancée sans shell. Pour un argument avec des espaces, écrivez une liste : `["psql", "-h", "…"]`.

## Conteneurs Docker

L'onglet **Docker** du panneau du bas (ou **Navigation > Conteneurs Docker**) liste les conteneurs du poste, ou du serveur du dossier distant, et se relit toutes les 2 secondes. Ceux du dossier ouvert viennent en premier : lancés par son `docker compose`, ou dont le nom contient celui du dossier.

- **Journaux** : un clic sur un conteneur affiche ses 1 000 dernières lignes puis suit la suite. Les `fichier.go:12` y sont cliquables. Après un redémarrage, ou si des tests recréent un conteneur du même nom, le suivi reprend tout seul et les lignes précédentes restent. **Heures** ajoute celle de chaque ligne.
- **Actions** : démarrer, arrêter, redémarrer, ouvrir un terminal dans le conteneur. Arrêter ou redémarrer un conteneur qui ne vient pas du dossier demande une confirmation.
- **Ports** : un clic sur un port donne son adresse. Dossier ouvert en SSH, il est d'abord redirigé vers le poste, même s'il n'est pas publié.
- **Podman** : il est employé tout seul s'il est installé sans Docker. Sinon, `"containers": "podman"` dans les réglages le choisit. La valeur est une commande avec ses options, par exemple `"sudo -n podman"` ou `"docker --context autre"`. Sans `root`, l'adresse d'un conteneur Podman n'est pas joignable : seuls ses ports publiés s'ouvrent.
- Dossier ouvert en SSH, `containers` et `databases` se lisent dans les réglages du projet ou dans ceux du serveur (`~/.config/triskell/settings.json`), pas dans ceux du poste.
- Avec Docker, votre compte doit être dans le groupe `docker`. Triskell ne supprime aucun conteneur et ne lit pas leurs variables d'environnement.
- Fermer un terminal quitte le shell du conteneur. Si un programme y tourne encore, ou si Triskell est fermé avant, Docker le laisse tourner jusqu'à l'arrêt du conteneur.

## Journal des erreurs

L'onglet **Journal** du panneau du bas garde les messages d'erreur affichés par Triskell, y compris après un redémarrage : date, dossier ouvert, et nombre de fois si la même erreur se répète. Le nombre entre parenthèses est celui des erreurs arrivées depuis votre dernier passage. On y trouve aussi les défauts internes de Triskell, avec leur détail, utile pour les signaler.

Les 200 dernières erreurs sont gardées sur le poste, rien n'est envoyé. Avant de copier le journal pour quelqu'un, relisez-le : un message peut citer un chemin ou une adresse. La sortie des tâches et des tests reste dans leur terminal.

## Charge de Triskell

La barre d'état montre le processeur et la mémoire utilisés par Triskell et par tout ce qu'il a lancé : serveurs de langage, terminaux, tests, débogueur. Dossier ouvert en SSH, un second résumé donne ceux de l'agent sur le serveur. Dans une fenêtre étroite, seule l'icône reste.

Un clic (ou **Affichage > Charge de Triskell**) l'ouvre en bas de la barre latérale, où elle reste pendant le travail. Sa hauteur se règle à la souris, et l'affichage choisi revient au lancement suivant.

- **Barres** : processeur et mémoire de chaque programme, puis la mémoire disponible sur la machine.
- **Historique** : les quinze dernières minutes, poste et serveur. La souris, ou les flèches du clavier, montrent les valeurs d'un instant et les programmes qui pesaient le plus. L'historique repart de zéro à chaque lancement.

100 % de processeur correspond à un cœur entier. La mémoire est celle propre à chaque programme, sans les bibliothèques partagées.

## Nouveau fichier

**Ctrl+N**, un double-clic dans le vide de la barre d'onglets, ou l'explorateur ouvrent aussitôt un onglet « Nouveau fichier » où écrire. Le nom n'est demandé qu'à l'enregistrement (Ctrl+S) : un chemin dans le projet, dont les dossiers manquants sont créés. Un fichier existant n'est jamais écrasé.

D'ici là, le texte est gardé dans la session, hors du projet, et revient après une fermeture ou un arrêt brutal. Lancer une tâche ou un test n'enregistre que les fichiers qui ont déjà un nom. Couleurs, complétion et erreurs arrivent avec l'extension du fichier, donc après l'enregistrement.

## Reprise de session

En rouvrant un dossier, vous retrouvez ses onglets, la position du curseur, les points d'arrêt et le texte non enregistré, même après un arrêt brutal.
Sans dossier indiqué au lancement, le dernier dossier approuvé est rouvert.
Les sessions sont dans `~/.config/Triskell/sessions`, lisibles par vous seul.

## Rechercher et remplacer

- **Fichiers** : motifs séparés par des virgules, `!` pour exclure (`*.go, !*_test.go, src/`). Les fichiers ignorés par Git sont écartés, sauf si la case est cochée.
- **Remplacer** : l'aperçu montre chaque changement, à appliquer ou à écarter un par un. En expression régulière : `$1`, `$<nom>`, `$&`, `\n`, `\t`.
- Un fichier avec du texte non enregistré est modifié dans l'éditeur seulement. Un fichier changé depuis la recherche n'est pas touché.
- **Annuler le dernier** rétablit les fichiers, tant que le dossier reste ouvert.

## Tâches du projet

**Ctrl+Maj+B** liste ce que le projet sait faire ; la dernière tâche lancée vient en tête. Les fichiers modifiés sont enregistrés avant.

- **Trouvées toutes seules**, à la racine : cibles du `Makefile` (avec leur commentaire `##`), scripts de `package.json`, fichiers exécutables de la racine et de `bin`, `script`, `scripts`, puis `go build`, `go vet`, golangci-lint, ruff et perlcritic s'ils sont installés.
- **Ajoutées par vous**, dans les réglages. `command` est lue par `/bin/sh` (sous Windows, celui de Git, sinon PowerShell) ; globaux ou du projet. La liste du projet, si elle n'est pas vide, remplace la liste globale :

```json
{
  "tasks": [
    { "name": "Serveur de dev", "command": "go run ./cmd/api --dev", "cwd": "${workspace}", "env": { "PORT": "8080" } }
  ]
}
```

Chaque tâche a son terminal, avec son résultat et des boutons pour la relancer ou l'arrêter.
Dans tous les terminaux, un emplacement comme `main.go:12:3`, `File "app.py", line 3` ou `at lib/Calc.pm line 5` s'ouvre d'un clic (Ctrl+clic dans un programme qui utilise la souris).

## Tests

Au-dessus de chaque test ouvert dans l'éditeur : **Lancer**, **Déboguer**, **Couverture**, puis le dernier résultat (cliquer pour sa sortie). Un échec affiche sa sortie aussitôt.
Les fichiers modifiés sont enregistrés avant chaque lancement.

**Relancer les tests en échec** : bouton de la vue Tests, ou Ctrl+Maj+F10. Si on arrête la relance, les tests qu'elle n'a pas atteints restent en échec.

### Commande de test personnalisée

**L'assistant** (roue dentée de la vue Tests, ou **Configurer les commandes de test** dans la palette) écrit ces réglages pour vous. **Pour** choisit où : ce projet, ou tous les projets. Il remplit les cases vides à partir d'un modèle : les commandes habituelles (`go test`, `dlv`, pytest, `prove`), ou les vôtres, voir plus bas.
La vue Tests indique, pour chaque langage, si c'est votre commande ou le lanceur intégré qui servira ; les bulles des boutons au-dessus des tests aussi.

`testCommands` remplace le lanceur d'un langage (`go`, `python`, `perl`) par votre commande, lue par `/bin/sh`. Par exemple :

```json
{
  "testCommands": {
    "go": {
      "command": "docker compose run --rm tests go test -v -run='^{TestName}$' ./{Dir}",
      "all": "docker compose run --rm tests go test -v ./..."
    },
    "python": "pytest -v {File}::{TestName}"
  }
}
```

- `{File}` : fichier du test. `{Dir}` : son dossier, pour les outils qui refusent un fichier. Les deux partent du dossier du projet, ou du module Go s'il est dans un sous-dossier ; la commande y est lancée.
- `{TestName}` : nom du test. Pour un paquet Go entier, il vaut `.*` ; pour un fichier Python entier, `::{TestName}` est retiré.
- `{FunctionName}` : en Python, la fonction seule, sans ses classes ni les paramètres du cas : `test_a` pour `TestCas::test_a[1]`, qui lance donc tous ses cas. Pour une classe, son nom. Pour un fichier entier, `::{FunctionName}` et `-k {FunctionName}` sont retirés. Ailleurs, comme `{TestName}`. Exemple : `pytest -v {File} -k {FunctionName}` ; attention, `-k` cherche ce texte partout dans le nom du test, de sa classe et de son fichier : `test_a` lance aussi `test_ab`, et tout `test_app.py`. Pour un seul test à coup sûr, gardez `{File}::{TestName}`.
- `all` (facultatif) : lance tous les tests en une fois, sans paramètre. Sinon, la commande est lancée paquet par paquet ou fichier par fichier.
- Dossier ouvert en SSH : la commande tourne sur le serveur, avec l'environnement du serveur. `remote` (facultatif) règle ce cas : `true` (par défaut) pour la même commande, `false` pour le lanceur intégré, une autre commande, ou un objet avec `command` et `all`.
- La commande tourne dans un terminal, qui indique la machine et où l'on peut répondre à ses questions. « Arrêter » lui envoie Ctrl+C.
- Les résultats sont lus dans sa sortie (`go test`, pytest, prove) ; `-v` donne celui de chaque test. Sans résultat reconnu, aucun test n'est marqué réussi.

**Déboguer** et **Couverture** gardent le lanceur intégré, sauf en Go avec `debug` et `coverage` :

```json
"go": {
  "command": "…",
  "debug": "docker compose run --rm -p 127.0.0.1:{Port}:{Port} tests dlv test ./{Dir} --headless --listen=:{Port} --api-version=2 -- -test.v -test.run='^{TestName}$'",
  "coverage": {
    "command": "go test -v -coverprofile={Profile} -run='^{TestName}$' ./{Dir}",
    "all": "go test -v -coverprofile={Profile} ./..."
  }
}
```

- `debug` lance Delve en serveur (`dlv test --headless`) sur `{Port}`, un port libre choisi par Triskell. Dans un conteneur, publiez ce port sur `127.0.0.1` seulement : Delve ne demande pas de mot de passe. Triskell s'y joint dès que Delve écoute et retrouve les fichiers du projet, même si le conteneur leur donne un autre chemin.
- Les points d'arrêt s'ajoutent et se retirent à tout moment, même pendant que le test tourne : clic dans la marge ou F9, Maj+clic pour une condition.
- `coverage` écrit un profil de `go test -coverprofile` dans `{Profile}`. Dans un conteneur, écrivez-le dans le projet puis copiez-le : `… && cp coverage.out {Profile}`. Pour un seul test ou paquet, seuls les fichiers atteints et ceux du paquet sont affichés.
- Une commande `remote` à part a ses propres `debug` et `coverage`.

**Modèles** : pour réutiliser les commandes d'un script d'équipe dans plusieurs projets, donnez-leur un nom dans `~/.config/triskell/settings.json`. L'assistant les propose alors dans sa liste.

```json
"testTemplates": {
  "Script d'équipe": {
    "go": { "command": "mes_tests.sh --run='^{TestName}$' {Dir}", "all": "mes_tests.sh" },
    "perl": "mes_tests.sh {File}"
  }
}
```

## Couverture des tests

Vue **Tests**, bouton « avec la couverture » : pour tout le projet, un fichier ou un seul test. Rien à installer dans le projet.

- **Dans l'éditeur**, le numéro de ligne est vert si la ligne a été lancée, rouge si elle ne l'a jamais été, orange si elle l'a été en partie (Go). Une ligne modifiée perd sa marque.
- **Go** : profil de `go test`. Chaque paquet est mesuré par ses propres tests, comme `go test -cover`.
- **Python** : compte comme coverage.py (lignes, `# pragma: no cover`), mais sans lire `.coveragerc`. Pendant une mesure, pytest-cov est mis en pause.
- **Perl** : lignes lancées dans les tests et leurs `fork` ; la mesure ralentit les tests.
- Les programmes lancés par un test dans un autre processus ne sont pas mesurés. Les fichiers de test sont écartés du calcul.

## Git

- **Valider** : fichier par fichier, bloc par bloc (barre au-dessus d'une comparaison), corriger ou annuler le dernier commit.
- **Historique** : graphe des branches, détail d'un commit au clic, report et annulation au clic droit, historique d'un seul fichier.
  - **Chercher** : le champ en tête de l'historique trouve un texte du message, un auteur (nom ou adresse) ou le début d'un identifiant. Il cherche dans la branche actuelle, ou dans toutes si elles sont affichées ; un identifiant est trouvé partout.
- **Comparer** deux branches ou deux commits : bouton sur une branche, clic droit sur un commit, bouton de l'historique ou palette. La section « Comparaison » liste les fichiers différents et les commits propres à chaque côté, et suit les branches quand elles avancent. **Seulement ce qu'apporte…** laisse de côté ce que l'autre branche a changé depuis leur séparation.
- **Branches** : créer, renommer, supprimer, fusionner, suivre une branche distante. Double-clic ou Entrée pour changer de branche. **Remises** : mettre de côté et reprendre.
- **Synchroniser ↓2 ↑3** : récupère, puis envoie. Les nombres datent de la dernière vérification du dépôt distant. Une branche qui n'y est pas encore a **Publier la branche** à la place.
- **Fichiers modifiés** : en liste ou en arbre (bouton de la section), avec les lignes ajoutées et supprimées. Un dossier de l'arbre s'indexe ou s'annule d'un coup. Les boutons d'une ligne restent visibles une fois qu'elle est choisie.
- **Dans l'explorateur** : lettre et couleur de chaque fichier modifié (`M`, `A`, `?` non suivi, `U` conflit), point sur les dossiers qui en contiennent, fichiers et dossiers ignorés en gris. Clic droit > **Voir les modifications** ouvre la comparaison.
- **Modifications en cours qui gênent** : pour changer de branche ou récupérer, Triskell propose de les remiser, puis de les reprendre. Ce qui ne peut pas l'être reste dans les remises.
- **Envoi refusé, car le dépôt distant a avancé** : Triskell propose de fusionner ou de rebaser, puis d'envoyer.
- **Conflits** : cliquer sur un fichier en conflit l'ouvre en trois volets, la version actuelle à gauche, le résultat au centre, la version entrante à droite.
  - Pour chaque conflit : garder la gauche, la droite ou les deux, avec les flèches de la marge ou la barre du haut. Le résultat se retouche aussi à la main et Ctrl+Z annule. Alt+F5 va au conflit suivant.
  - « Marquer comme résolu » enregistre et indexe le fichier ; il reste ensuite à continuer ou à abandonner l'opération.
  - Pendant un rebasage, la gauche est la branche d'arrivée et la droite votre commit : les titres le rappellent.
  - Fichier binaire, ou supprimé d'un côté : garder une version entière avec les flèches de la liste.

- **Dans l'éditeur** : lignes ajoutées, modifiées et supprimées dans la marge (cliquer pour comparer, Alt+F5 pour la suivante), auteur de la ligne courante. Au clic droit dans le code, ou dans la palette :
  - **Comparer avec la version précédente** : vos modifications en cours, enregistrées ou non, face au dernier commit ; sans modification, ce que le dernier commit du fichier a changé. Les flèches au-dessus passent d'une version à l'autre, renommages compris.
  - **Historique du fichier** : ses commits, dans la vue Git.
  - **Afficher ou masquer l'auteur de chaque ligne** : colonne à gauche du code, gardée d'un lancement à l'autre. Cliquer sur un nom montre son commit ; cliquer sur l'identifiant ouvre aussi ce qu'il a changé dans le fichier.

Triskell ne force jamais un envoi (`push --force`).

## Réglages

Deux fichiers, avec les mêmes clés :

- **globaux**, pour tous les projets : `~/.config/triskell/settings.json` (Ctrl+,) ;
- **du projet**, à partager avec l'équipe dans Git : `.triskell/settings.json`.

`shell` choisit le shell des terminaux du poste (`bash`, `pwsh`, ou un chemin) ; vide, c'est celui du compte.

Ce que le projet redéfinit l'emporte ; le reste vient des réglages globaux. Les objets (`tools`, `lsp`, `testCommands`, `themes`…) se complètent clé par clé ; les listes (`launch`, `tasks`, `perlInclude`) se remplacent en entier. Une liste `launch` ou `tasks` vide ne redéfinit rien, et `null` annule une clé globale de `testCommands`.

```json
{
  "formatOnSave": true,
  "perlInclude": ["lib", "local/lib/perl5"],
  "tools": { "python": "${workspace}/.venv/bin/python" },
  "launch": [
    { "name": "API", "language": "go", "program": "cmd/api", "args": ["--dev"], "env": { "PORT": "8080" } }
  ]
}
```

### Thèmes

**Affichage > Choisir un thème…** propose les thèmes intégrés avec un aperçu ; **Personnaliser le thème…** copie le thème affiché dans vos réglages.
Un thème peut aussi n'indiquer que ce qu'il change. Placé dans les réglages du projet, il est partagé avec l'équipe :

```json
{
  "theme": "equipe",
  "themes": {
    "equipe": { "label": "Équipe", "extends": "nord", "colors": { "accent": "#ff9d5c" }, "syntax": { "keyword": "#ff9d5c" } }
  }
}
```

Thèmes intégrés : `dark`, `light`, `seti`, `one-dark`, `dracula`, `nord`, `monokai`, `gruvbox`, `solarized-dark`, `solarized-light`, `github-light`, `contraste`.
Clés de `colors` : `bg`, `side`, `panel`, `line`, `text`, `muted`, `accent`, `accentText`, `hover`, `selection`, `error`, `warning`, `ok`.
Clés de `syntax` : `comment`, `keyword`, `string`, `number`, `type`, `variable`, `operator`.

Icône de Triskell : `build/icon.svg`, et `build/icon-petit.svg` jusqu'à 48 px. Après un changement, `npm run icons` refait toutes les tailles. Les logos de Go et de Python et le chameau de Perl sont des marques de leurs propriétaires.

Icônes de fichiers : [seti-ui](https://github.com/jesseweed/seti-ui) (MIT). Aperçu Markdown : [marked](https://github.com/markedjs/marked) (MIT) et [DOMPurify](https://github.com/cure53/DOMPurify) (Apache 2.0 ou MPL 2.0).

Sans réglage, `.venv` ou `venv` à la racine du projet est utilisé pour Python.

## Confiance

Serveurs de langage, Git, tests et débogueur peuvent exécuter du code du projet (`perl -c` lance les blocs `BEGIN`).
Une requête d'un fichier `.http` ou `.hurl` peut envoyer des fichiers du projet et des variables d'environnement.
Triskell demande donc l'accord à la première ouverture d'un dossier ; sinon il se limite à l'édition.

## Développer

```sh
npm run typecheck
npm test          # les tests Delve et debugpy sont ignorés si l'outil manque
npm run dist      # paquets du système où l'on est : .deb et AppImage, ou installateur Windows, dans release/
npm run dist:all  # sous Linux : les deux
```

`npm run dist -- linux win --dir` choisit les systèmes ; `--dir` s'arrête au dossier de l'application, plus rapide. Linux construit aussi le paquet Windows : un `.zip`, plus un installateur si Wine est présent. Windows ne construit que le sien, et télécharge alors sur nodejs.org le Node.js destiné aux serveurs SSH ; sans réseau, il faudra Node.js 22 sur le serveur. macOS n'est pas pris en charge.

**Publier une version** : sur GitHub, **Actions > Version > Run workflow**, choisissez le type, puis **Run workflow**. En ligne de commande : `gh workflow run version.yml -f type=correctif`.

| Type | Numéro |
|---|---|
| `correctif` | 0.2.0 → 0.2.1 |
| `nouveautes` | 0.2.0 → 0.3.0 |
| `majeure` | 0.2.0 → 1.0.0 |
| `actuel` | celui de `package.json`, avec le texte de `NOUVEAUTES.md` |
| `essai` | inchangé ; tout est construit et essayé, rien n'est envoyé |

GitHub (`.github/workflows/version.yml`) lance les tests, construit et essaie les paquets Linux et Windows, puis, si tout a réussi, commite le numéro sur `main`, crée l'étiquette et remplit une version **en brouillon** dans la page [Releases](https://github.com/svandecappelle/Triskell/releases). Relisez-la et cliquez sur **Publish release** : Triskell la propose alors à tous. La case « Publier aussitôt » saute cette relecture. Un brouillon « INCOMPLET » vient d'un essai manqué ; le suivant l'efface. Faites ensuite `git pull` pour recevoir le nouveau numéro.

Le dépôt étant privé, seules les personnes qui y ont accès reçoivent les mises à jour, avec `gh`. Sur un compte personnel, chaque invité peut aussi écrire dans le dépôt, donc publier une fausse version ; une organisation permet un accès en lecture seule. L'adresse (`RELEASES` dans `scripts/dist.mjs`) est inscrite dans chaque paquet.

Pour un serveur interne : `TRISKELL_UPDATE_URL=https://serveur/triskell npm run dist`, puis déposez-y les paquets et, en dernier, les `latest*.yml` de `release/`. `node scripts/smoke.mjs <programme>` vérifie qu'un paquet démarre.

Les paquets ne sont pas signés : qui peut écrire dans le dépôt, ou sur ce serveur, peut diffuser une fausse version. Limitez-en l'accès.

Dans le code, les chemins s'écrivent toujours avec `/` : passer par `src/main/paths.ts`, `spawn.ts` et `which.ts` plutôt que par `node:path` et `node:child_process`.

- `src/main` : fichiers, Git, tests, outils, processus
- `src/agent` : partie envoyée sur un serveur pour ouvrir un dossier par SSH ; `src/main/workspace.ts` est commun aux deux
- `src/renderer` : interface ; `lsp.ts` relie les serveurs à Monaco
- `src/shared` : protocoles LSP et DAP
- `src/go-lsp` et `resources/go` : analyse Go sans gopls
- `src/go-lint` : golangci-lint dans « Problèmes »
- `src/perl-lsp` : références et renommage Perl
- `src/perl-dap` : débogueur Perl

## Limites connues

- Tâches : les fichiers inclus par un `Makefile` (`include`) ne sont pas lus ; un chemin avec des espaces n'est cliquable que dans une trace Python.
- Fichiers UTF-8 uniquement.
- Requêtes HTTP : pas d'environnements (`http-client.env.json`), de scripts `{% … %}` ni de proxy. Reprendre une valeur d'une réponse, ou accepter un certificat auto-signé ou d'entreprise, demande un fichier `.hurl`.
- Fichiers `.hurl` : ni `xpath`, ni `certificate`, ni options de proxy, de certificat client ou de sortie ; `repeat` non plus.
- SSH : serveurs Linux seulement. Sans Node.js 22 sur place, il faut un x86-64 avec glibc 2.28 ou plus récent (Debian 10, RHEL 8, Ubuntu 20.04). Pas de redirection de port automatique : utiliser le bouton **Ports** ou, sous Linux, `LocalForward` dans `~/.ssh/config`.
- Perl : les expressions s'évaluent dans la fonction en haut de la pile ; un point d'arrêt ajouté pendant l'exécution prend effet à l'arrêt suivant ; pas de lecture de l'entrée standard en débogage.
- Go sans gopls : corrections rapides limitées aux imports ; les paquets d'une dépendance absente du poste ne sont pas proposés ; un paquet ne se renomme pas ; les fichiers réservés à une autre plateforme sont signalés, pas modifiés.
- Perl, références et renommage : le code est lu, pas exécuté. Un appel sur un objet de classe inconnue ou un nom fabriqué à l'exécution est signalé, à vérifier. Un paquet ou un attribut `has` ne se renomme pas ; un fichier qui n'est pas en UTF-8 non plus.

## Licence

Triskell est distribué sous licence MIT : voir [LICENSE](LICENSE). Les composants qu'il embarque gardent la leur.
