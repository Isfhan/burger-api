# BurgerAPI Examples

Each example shows one framework feature. Every example depends on
`burger-api` through `link:burger-api`, so it uses your local checkout.

## Setup

```bash
# One-time: register the framework for linking
cd packages/burger-api && bun link

# Then in any example:
cd examples/<name> && bun link burger-api
```

## Run an example

```bash
cd examples/<name>
bun run src/index.ts
```

## Run all example tests

From `packages/burger-api` (needs `bun run build` first):

```bash
bun run test:examples
```

Each example's `api.test.ts` starts its own server.

## Examples

### Core (8)

| Name | Feature |
|------|---------|
| `basic` | Minimal app with a single route |
| `basic-js` | Minimal JavaScript app: `.js` routes with JSDoc |
| `routing` | File-based routing, dynamic params, groups |
| `nested-dynamic-routes` | Deeply nested `[userId]/[postId]` params |
| `wildcard-routes` | `[...]` catch-all routes, priority rules |
| `lifecycle-hooks` | All 6 hook points |
| `page-routing` | File-based page routing: HTML and TSX pages |
| `production-app` | Global hooks and OpenAPI; built by the CLI build tests |

### Validation & Errors (4)

| Name | Feature |
|------|---------|
| `validation` | Zod validation: query, body, params |
| `validation-advanced` | Coercion, response validation, shared schemas |
| `error-handling` | `ValidationError` to 422 RFC 9457 |
| `error-classes` | `NotFoundError`, `UnauthorizedError`, `ForbiddenError` |

### OpenAPI (1)

| Name | Feature |
|------|---------|
| `openapi-config` | `openapi.config.ts` convention, docs auth, custom metadata |

### Plugins & Providers (2)

| Name | Feature |
|------|---------|
| `plugin` | Plugin system via `src/plugins.ts` convention |
| `providers` | Service injection via `src/providers.ts` convention |

### Framework Methods (1)

| Name | Feature |
|------|---------|
| `build-config` | `burger.build.ts` for CLI/AOT production builds |

### Context & CORS (2)

| Name | Feature |
|------|---------|
| `context` | The main `BurgerContext` properties |
| `cors` | CORS via ecosystem hook |

### Ecosystem (2)

| Name | Feature |
|------|---------|
| `ecosystem-hooks` | All 13 official hooks |
| `ecosystem-plugins` | The `api-key` plugin |

### WebSocket (1)

| Name | Feature |
|------|---------|
| `websocket-chat` | File-based WebSocket route with hooks, services and config |

### Deploy (3)

| Name | Feature |
|------|---------|
| `deploy-cloudflare` | Cloudflare Workers: `wrangler.toml` + fetch export |
| `deploy-vercel` | Vercel Functions: `vercel.json` + fetch export |
| `deploy-deno` | Deno: `deno serve` fetch export |

## Conventions

- Each example has `src/` with the app code
- Tests live at the example root (`api.test.ts`)
- All imports use `'burger-api'` (linked to the local package)
- Route convention files: `route.ts`, `schema.ts`, `hooks.ts`, `openapi.ts`, `config.ts`
- App files: `index.ts`, `hooks.ts`, `plugins.ts`, `providers.ts`, `openapi.config.ts`, `types.ts`
