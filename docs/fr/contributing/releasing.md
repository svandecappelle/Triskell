---
title: "Publier une version"
description: "Construire et publier une version de Triskell avec GitHub Actions, ou la diffuser depuis un serveur interne."
---

# Publier une version

Sur GitHub, **Actions > Version > Run workflow**, choisissez le type, puis **Run workflow**. En ligne de commande : `gh workflow run version.yml -f type=correctif`.

| Type | Numéro |
|---|---|
| `correctif` | 0.2.0 → 0.2.1 |
| `nouveautes` | 0.2.0 → 0.3.0 |
| `majeure` | 0.2.0 → 1.0.0 |
| `actuel` | celui de `package.json`, avec le texte de `NOUVEAUTES.md` |
| `essai` | inchangé ; tout est construit et essayé, rien n'est envoyé |

GitHub (`.github/workflows/version.yml`) lance les tests, construit et essaie les paquets Linux et Windows, puis, si tout a réussi, commite le numéro sur `main`, crée l'étiquette et remplit une version **en brouillon** dans la page [Releases](https://github.com/svandecappelle/Triskell/releases). Relisez-la et cliquez sur **Publish release** : Triskell la propose alors à tous. La case « Publier aussitôt » saute cette relecture. Un brouillon « INCOMPLET » vient d'un essai manqué ; le suivant l'efface. Faites ensuite `git pull` pour recevoir le nouveau numéro.

## Accès au dépôt

Le dépôt est public : Triskell propose la mise à jour à tous, sans compte GitHub. Pour des versions dans un dépôt privé, seules les personnes qui y ont accès reçoivent les mises à jour, avec `gh`. Sur un compte personnel, chaque invité d'un dépôt privé peut aussi y écrire, donc publier une fausse version ; une organisation permet un accès en lecture seule.

L'adresse (`RELEASES` dans `scripts/dist.mjs`) est inscrite dans chaque paquet.

Les paquets ne sont pas signés : qui peut écrire dans le dépôt, ou sur le serveur qui diffuse les versions, peut diffuser une fausse version. Limitez-en l'accès.

## Serveur interne

Pour un serveur interne : `TRISKELL_UPDATE_URL=https://serveur/triskell npm run dist`, puis déposez-y les paquets et, en dernier, les `latest*.yml` de `release/`.
