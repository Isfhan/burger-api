# Deploy: Cloudflare Workers

The same WinterCG app as `deploy-vercel` and `deploy-deno`. Only the entry
file and the config differ.

## Files

- `src/index.ts`: the app and the Workers export
- `wrangler.toml`: Workers config (`main = "src/index.ts"`)

## Run locally

```bash
bun link burger-api
bun test
npx wrangler dev
```

## Deploy

```bash
npx wrangler deploy
```

## How it works

- `src/index.ts` exports the standard Workers shape:
  `export default { fetch: toFetchHandler(burger) }`.
- Routes are declared with `apiRoutes`, so there is no filesystem scanning
  at runtime.
- The module graph has no `bun` imports, so `wrangler` bundles the file as
  it is for the Workers runtime.
