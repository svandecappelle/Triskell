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

**[Documentation en français](docs/fr/index.md)** · **[English documentation](docs/en/index.md)**

## Installer

Les paquets sont dans la page [Releases](https://github.com/svandecappelle/Triskell/releases/latest), pour Linux et Windows 10 ou 11, en 64 bits.

| Système | Fichier | Installation |
|---|---|---|
| Debian, Ubuntu | `triskell_<version>_amd64.deb` | `sudo apt install ./triskell_<version>_amd64.deb` |
| Autres Linux | `Triskell-<version>.AppImage` | rendre le fichier exécutable (`chmod +x`), puis le lancer |
| Windows | `Triskell-<version>-win-x64.exe` | lancer l'installateur |
| Windows, sans installation | `Triskell-<version>-win-x64.zip` | extraire, puis lancer `Triskell.exe` |

Depuis les sources, avec Git et Node.js :

```sh
git clone https://github.com/svandecappelle/Triskell.git
cd Triskell
npm install
npx install-electron     # télécharge le binaire Electron
npm run setup:sandbox    # Ubuntu 24.04+ seulement, une fois : active le bac à sable (sudo)
npm start                # ou : npm start -- /chemin/du/projet
```

Sous Windows, les mêmes commandes se lancent dans PowerShell, sans `setup:sandbox`. Cas particuliers : [installation](docs/fr/getting-started/installation.md), [Windows](docs/fr/getting-started/windows.md), [WSL](docs/fr/getting-started/wsl.md).

## Documentation

- **Démarrer** : [premier lancement](docs/fr/getting-started/first-launch.md), [mises à jour](docs/fr/getting-started/updates.md), [raccourcis clavier](docs/fr/editor/keyboard-shortcuts.md)
- **Coder** : [problèmes](docs/fr/coding/problems.md), [tâches](docs/fr/coding/tasks.md), [débogage](docs/fr/coding/debugging.md), [Git](docs/fr/coding/git.md)
- **Tester** : [lancer les tests](docs/fr/testing/running-tests.md), [commandes personnalisées](docs/fr/testing/custom-commands.md), [couverture](docs/fr/testing/coverage.md)
- **Outils** : [requêtes HTTP](docs/fr/tools/http-requests.md), [appels enchaînés](docs/fr/tools/hurl.md), [base de données](docs/fr/tools/database.md), [conteneurs](docs/fr/tools/containers.md)
- **À distance** : [dossier par SSH](docs/fr/remote/ssh.md), [configurer la connexion](docs/fr/remote/ssh-setup.md)
- **Référence** : [réglages](docs/fr/reference/settings.md), [thèmes](docs/fr/reference/themes.md), [limites connues](docs/fr/reference/limitations.md)
- **Contribuer** : [développer Triskell](docs/fr/contributing/development.md), [publier une version](docs/fr/contributing/releasing.md)

Toutes les pages sont dans le [sommaire](docs/fr/index.md).

## Licence

Triskell est distribué sous licence MIT : voir [LICENSE](LICENSE). Les composants qu'il embarque gardent la leur.
