---
title: "Requêtes HTTP"
description: "Écrire des appels HTTP dans un fichier .http et lire la réponse à côté."
---

# Requêtes HTTP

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
- **Variables** : `@nom = valeur` vaut pour tout le fichier. D'autres sont [fournies par Triskell](#variables-fournies).
- **Fichiers** : une ligne `< ./photo.png` dans le contenu y met ce fichier, aussi dans un envoi `multipart/form-data`. Il doit être dans un dossier ouvert.
- **Redirections** : elles sont suivies, sans donner `Authorization` ni `Cookie` à un autre site. `# @no-redirect` avant la requête montre la redirection elle-même.
- **Sans délai maximal** : le service peut être arrêté sur un point d'arrêt. **Annuler** coupe la connexion et garde ce qui est arrivé.
- **Dossier distant** : la requête part du serveur. `localhost` y désigne donc le serveur, sans port à rediriger.

## Variables fournies

Triskell calcule ces valeurs à l'envoi :

```http
{{$uuid}}
{{$timestamp}}
{{$isoTimestamp}}
{{$randomInt 1 100}}
{{$processEnv NOM}}
```

La dernière lit une variable d'environnement : un jeton n'a pas à être écrit dans le dépôt.

## Limites

Pas d'environnements (`http-client.env.json`), de scripts `{% … %}` ni de proxy. Reprendre une valeur d'une réponse, ou accepter un certificat auto-signé ou d'entreprise, demande un [fichier `.hurl`](hurl.md).
