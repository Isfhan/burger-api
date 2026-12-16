# OpenAPI Config Example

Shows the `src/openapi.config.ts` app file: OpenAPI metadata, the docs UI and
docs auth.

## Files

- `src/openapi.config.ts`: found by the framework at startup. Sets the title,
  version, servers, contact, `docsPath: '/docs'`, the Scalar docs UI
  (`scalarDocs()`), and optional docs auth.
- `src/index.ts`: creates the app and starts the server. No OpenAPI code here.
- `src/api/products/` and `src/api/products/[id]/`: routes with `schema.ts`
  and `openapi.ts`, so they show up in the spec.

The spec is at `/openapi.json` and the docs UI at `/docs`.

## Run

```bash
bun link burger-api
bun run src/index.ts
```

## Docs auth

Set the credentials in the environment to protect `/docs` with basic auth.
Never hardcode them:

```bash
DOCS_USERNAME=admin DOCS_PASSWORD='change-me' bun run src/index.ts
```

Without `DOCS_USERNAME` and `DOCS_PASSWORD`, `/docs` is open (for local
development).

## Test

```bash
bun test api.test.ts
```
