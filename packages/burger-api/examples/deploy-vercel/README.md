# Deploy: Vercel

The same WinterCG app as `deploy-cloudflare` and `deploy-deno`. Only the
entry file and the config differ.

## Files

- `api/index.ts`: the app and the Vercel export
- `vercel.json`: rewrites every path to `/api`

## Run locally

```bash
bun link burger-api
bun test
npx vercel dev
```

## Deploy

```bash
npx vercel --prod
```

## How it works

- `api/index.ts` exports the web-standard shape
  `export default { fetch: toFetchHandler(burger) }` and runs on the Node.js
  runtime (`export const runtime = 'nodejs'`).
- `vercel.json` sends every path to `/api`, so `toFetchHandler` does the
  routing (dynamic params, 404s, methods).
- Routes are declared with `apiRoutes`, so there is no filesystem scanning
  at runtime, and there are no `bun` imports in the module graph.
