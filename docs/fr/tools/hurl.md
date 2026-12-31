---
title: "Appels enchaînés avec Hurl"
description: "Enchaîner des appels HTTP dans un fichier .hurl : valeurs reprises d'une réponse à l'autre et vérifications."
---

# Appels enchaînés avec Hurl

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

## Variables communes

Le réglage `httpVariables` vaut aussi pour les [fichiers `.http`](http-requests.md), où `@nom = valeur` passe avant lui :

```json
"httpVariables": { "base": "http://localhost:8080" }
```

## Limites

Ni `xpath`, ni `certificate`, ni options de proxy, de certificat client ou de sortie ; `repeat` non plus.
