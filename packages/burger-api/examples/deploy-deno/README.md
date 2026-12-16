# Deploy: Deno

The same WinterCG app as `deploy-cloudflare` and `deploy-vercel`. Only the
entry file and the config differ.

## Files

- `src/index.ts`: the app and the `deno serve` export
- `deno.json`: maps `burger-api` to the npm package (`npm:burger-api`)

## Run locally

```bash
bun link burger-api
bun test
deno serve --port 8000 src/index.ts
```

## Deploy

Push to Deno Deploy and point it at `src/index.ts` (it uses `deno serve`).

## How it works

- `src/index.ts` exports the `deno serve` shape:
  `export default { fetch: toFetchHandler(burger) }`.
- Routes are declared with `apiRoutes`, so there is no filesystem scanning
  at runtime, and there are no `bun` imports in the module graph.
