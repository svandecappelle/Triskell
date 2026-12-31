---
title: "Commandes de test personnalisées"
description: "Remplacer le lanceur de tests intégré par votre commande : conteneur, script d'équipe, débogage et couverture en Go."
---

# Commandes de test personnalisées

## L'assistant

**L'assistant** (roue dentée de la vue Tests, ou **Configurer les commandes de test** dans la palette) écrit ces réglages pour vous. **Pour** choisit où : ce projet, ou tous les projets. Il remplit les cases vides à partir d'un modèle : les commandes habituelles (`go test`, `dlv`, pytest, `prove`), ou les vôtres, voir plus bas.
La vue Tests indique, pour chaque langage, si c'est votre commande ou le lanceur intégré qui servira ; les bulles des boutons au-dessus des tests aussi.

## Le réglage testCommands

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

## Débogage et couverture en Go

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

## Modèles

Pour réutiliser les commandes d'un script d'équipe dans plusieurs projets, donnez-leur un nom dans `~/.config/triskell/settings.json`. L'assistant les propose alors dans sa liste.

```json
"testTemplates": {
  "Script d'équipe": {
    "go": { "command": "mes_tests.sh --run='^{TestName}$' {Dir}", "all": "mes_tests.sh" },
    "perl": "mes_tests.sh {File}"
  }
}
```
