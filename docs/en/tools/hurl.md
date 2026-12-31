---
title: "Chained calls with Hurl"
description: "Chain HTTP calls in a .hurl file: values carried from one response to the next, and checks."
---

# Chained calls with Hurl

A `.hurl` file follows the [Hurl](https://hurl.dev) format: each call can reuse a value from an earlier response, and check its own. There is nothing to install, and `hurl --test` runs the same file in a CI.

```hurl
POST {{base}}/login
{ "name": "test", "password": "{{password}}" }
HTTP 200
[Captures]
token: jsonpath "$.token" redact

GET {{base}}/articles
Authorization: Bearer {{token}}
HTTP 200
[Asserts]
jsonpath "$.articles" count > 0
header "Content-Type" contains "json"
```

- **Run**: **Run all**, above the first call, or **Run up to here** and **Ctrl+Enter**, which start from the top of the file and stop at the chosen call. The first failure stops the sequence.
- **Response**: the list of calls is at the top of the pane; a click shows the response, the headers and the **Checks** of a call, with what was received. Clicking a check leads to its line. `redact` hides a captured value, but not the response it comes from.
- **Cookies**: kept from one call to the next, forgotten at the end of the run.
- **Variables**: those from `[Captures]`, from `variable: name=value` in `[Options]`, from the `httpVariables` setting, or from the environment (`HURL_VARIABLE_password`), for what must not be written in the repository.
- **Options**: `location` (redirects are not followed without it), `max-redirs`, `retry`, `retry-interval`, `delay`, `max-time`, `skip`, `user`, `header`, `insecure` (self-signed certificate).
- Anything Triskell cannot read is rejected with its line number, before anything is sent.

## Shared variables

The `httpVariables` setting also applies to [`.http` files](http-requests.md), where `@name = value` takes precedence over it:

```json
"httpVariables": { "base": "http://localhost:8080" }
```

## Limitations

No `xpath`, no `certificate`, and no proxy, client certificate or output options; no `repeat` either.
