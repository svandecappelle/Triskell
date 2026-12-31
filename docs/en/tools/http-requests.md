---
title: "HTTP requests"
description: "Write HTTP calls in a .http file and read the response next to it."
---

# HTTP requests

A `.http` or `.rest` file contains calls, separated by `###`. **Send**, above each of them, or **Ctrl+Enter** sends it; the response is shown on the other side of the editor, in a tab that the next one reuses. The format is that of the REST Client extension for VS Code and of the JetBrains IDEs.

```http
@base = http://localhost:8080

### List the articles
GET {{base}}/articles
    ?page=2
    &sort=date
Authorization: Bearer {{$processEnv API_TOKEN}}

### Create one
POST {{base}}/articles
Content-Type: application/json

{ "id": "{{$uuid}}", "title": "Test" }
```

- **Response**: status, duration, size, colored content (JSON is aligned, without altering any number), headers received and sent. The first 5 MB are shown; binary content is not.
- **Variables**: `@name = value` applies to the whole file. Others are [provided by Triskell](#provided-variables).
- **Files**: a `< ./photo.png` line in the body inserts that file, including in a `multipart/form-data` request. It must be in an open folder.
- **Redirects**: they are followed, without passing `Authorization` or `Cookie` to another site. `# @no-redirect` before the request shows the redirect itself.
- **No timeout**: the service may be stopped at a breakpoint. **Cancel** closes the connection and keeps what has arrived.
- **Remote folder**: the request is sent from the server. `localhost` therefore means the server, with no port to forward.

## Provided variables

Triskell computes these values when sending:

```http
{{$uuid}}
{{$timestamp}}
{{$isoTimestamp}}
{{$randomInt 1 100}}
{{$processEnv NAME}}
```

The last one reads an environment variable: a token does not have to be written in the repository.

## Limitations

No environments (`http-client.env.json`), `{% … %}` scripts or proxy. Reusing a value from a response, or accepting a self-signed or company certificate, requires a [`.hurl` file](hurl.md).
