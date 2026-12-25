---
name: burger-api
description: Build APIs with BurgerAPI, the Bun-first framework where each route is a folder. Use when you add or change routes, schema.ts validation, hooks, config.ts, plugins, auth, WebSockets, streaming (SSE), tests or OpenAPI docs, when a frontend calls the API (OneType typed client), or when you run the burger-api CLI.
---

# BurgerAPI Development Skill

**Source of truth:** Docs: [burger-api.com/docs](https://burger-api.com/docs)

## Overview

BurgerAPI is an API framework for TypeScript and JavaScript. It is made for Bun
(1.4.4+) and also runs on Node 24+, Cloudflare Workers, Deno and Vercel.

- A route is a folder. Each file in it has one job
- **Hooks** = request lifecycle
- **Plugins** = application extensions
- Standard Schema validation (Zod default)
- OpenAPI 3.1 generation
- Handlers return standard Web `Response`
- Public context type: **`BurgerContext`**

## What do you want to do?

| Task | Do this | Read |
|------|---------|------|
| Add a route | `burger-api generate route users` | `references/routing.md` |
| Check input, type the reply | Edit the route's `schema.ts` | `references/validation.md` |
| Run code before or after requests | `src/hooks.ts`, or `hooks.ts` in one route | `references/hooks.md` |
| Add login, CORS, rate limits | `burger-api add <name>` | `references/hooks.md` |
| Call the API from a frontend | `burger-api generate client`, then `onetype<Api>(url)` | `references/client.md` |
| Stream an AI reply or live updates | `sse()` from `burger-api/sse` | `references/streaming.md` |
| Test a route | `createTestApp()` from `burger-api/testing` | `references/testing.md` |
| Change the API docs page | `src/openapi.config.ts` and `openapi.ts` | `references/openapi.md` |
| Build for production | `burger-api build` | `references/cli.md` |
| Find a problem | `burger-api doctor` | `references/cli.md` |

After each change, run `bun run typecheck` and `burger-api doctor`.

## Target project structure

```
burger.build.ts              # build-time only
src/
  index.ts
  plugins.ts                 # register plugins
  providers.ts               # declare shared services → ctx.services
  hooks.ts                   # global hooks
  openapi.config.ts          # OpenAPI metadata, docs UI, docs auth
  types.ts                   # app-wide type extensions (TS projects)
  api/<path>/
    route.ts
    schema.ts
    hooks.ts
    openapi.ts
    config.ts
ecosystem/
  hooks/
  plugins/
  skills/
```

Route directories are **self-contained** (no parent/group inheritance).  
Groups `(name)` only strip from the URL.

### Route convention files (first-class)

| File | Role |
|------|------|
| `route.ts` | `export async function GET(ctx: BurgerContext)`; with a schema, `defineRoute(GetSchema, (ctx) => …)` types `ctx.validated` |
| `schema.ts` | `export const GET = { body, form, query, params, headers, cookies, response }` |
| `hooks.ts` | Route hooks (no `onRequest`: it runs before routing) |
| `openapi.ts` | `export const GET = { summary, tags, ... }` |
| `config.ts` | Route options, read as `ctx.config` (core reads only `responseValidation`; `auth`, `cache`, `timeout` and others are for plugins and hooks) |

Per-method named exports (`GET`, `POST`, …) on route/schema/openapi.
Files can be `.ts`, `.js` or `.mjs`; never mix `route.ts` and `route.js` in
one directory. `middleware.*`, `use.*` and `webhook.*` are forbidden files
(startup error).

`config.ts` can also override per method: `export default { auth: false }`
plus `export const POST = { auth: { required: true } }`. Each method gets a
shallow merge of default + its own export (method keys win).

## Quick start

```ts
// src/index.ts: new Burger({...}) and serve() only
import { Burger } from 'burger-api';

const app = new Burger({
    apiDir: './src/api',
    apiPrefix: '/api',
    title: 'My API',
    version: '1.0.0',
});

await app.serve(4000);
```

`serve()` resolves to the port the server bound. `serve(0)` picks a free
port, which is handy in tests.

Other runtimes: `await app.fetchHandler()` or `toFetchHandler(app)` gives a
`(request, env?, ctx?) => Promise<Response>` for Cloudflare Workers, Vercel,
Deno and Node 24+ (HTTP only). On plain Node, `serve(app)` from
`@burger-api/node-server` runs an HTTP server with WebSocket support.

`serve()` shuts down gracefully on SIGTERM/SIGINT by default: it stops
accepting connections, lets running requests finish, closes WebSockets with
code 1001, runs provider `onStop` cleanup, and exits 0. Set
`shutdown: false` to install no signal handlers, or
`shutdown: { timeout?: seconds, delay?: seconds }` (defaults 10 and 0). Call
`await app.stop()` to do the same without exiting the process. A program with its
own SIGTERM or SIGINT handler stays in charge: call `await app.stop()` there.
`@burger-api/node-server` takes the same `shutdown` option in `serve(app, {
shutdown })`. Server options for Bun: `idleTimeout` (seconds, 0 to 255),
`reusePort`, and `http2`; they are ignored by `fetchHandler()` with a warning.

## Routing

- Dynamic: `api/users/[id]/route.ts` → `/api/users/:id` → `ctx.params.id`
- Wildcard: `api/files/[...]/route.ts` → `/api/files/*` → `ctx.wildcardParams`
- Priority: static > param > wildcard

```ts
// route.ts
import type { BurgerContext } from 'burger-api';

export async function GET(ctx: BurgerContext): Promise<Response> {
    return Response.json({ id: ctx.params.id });
}
```

With a `schema.ts`, wrap the handler in
`defineRoute(GetSchema, (ctx) => …)` to type `ctx.validated` (details in
`references/validation.md`).

## Context (`BurgerContext`)

Handlers and hooks receive `ctx`:

- `ctx.request`: raw `Request`; `ctx.method`, `ctx.url`, `ctx.headers`,
  `ctx.body` (`ctx.json()` / `ctx.text()`)
- `ctx.params`: `[param]` segments; `ctx.wildcardParams`: `[...]` segments
- `ctx.query`, `ctx.cookies`: parsed lazily
- `ctx.validated`: schema-checked data (see Validation)
- `ctx.route`: matched route metadata; `ctx.config`: from `config.ts`
- `ctx.ip`: client socket address, resolved lazily; `undefined` where the
  runtime exposes no client address (the Node adapter reads the socket)
- `ctx.publish(topic, message)`: send to every WS socket subscribed to
  `topic` (Bun only; throws on other runtimes / before `app.serve()`)
- `ctx.set`: response mutations
- `ctx.env`: platform bindings on WinterCG targets
- `ctx.services`: app services; app-scoped, shared and frozen (read only)
- `ctx.isStopping`: true once the app is stopping (`app.stop()` or a signal)

## Validation (`schema.ts`)

```ts
import { z } from 'zod';

export const POST = {
    body: z.object({ name: z.string() }),
    response: { 201: z.object({ id: z.string(), name: z.string() }) },
};
```

- Slots: `params`, `query`, `headers`, `cookies`, `body` (JSON), `form`
  (multipart or urlencoded, files included; a method has `body` or `form`,
  not both), `response` (keyed by status like `200` or class like `2xx`)
- After `transform`, before `beforeRoute`
- Failure: throw `ValidationError` → `onError` → default **422** + RFC 9457

## Hooks (6)

`onRequest` → routing → `transform` → validation → `beforeRoute` → handler → `afterRoute` → `mapResponse`  
Errors → `onError`

Scope order: request hooks run **Framework → Plugin → Global → Route**;
response hooks (`afterRoute` / `mapResponse`) run nearest-first
**Route → Global → Plugin → Framework**; `onError` is nearest-first too.

| Scope | Where |
|-------|--------|
| Global | `src/hooks.ts` |
| Route | `api/**/hooks.ts` |
| Plugin | via plugins |
| Framework | internal |

```ts
// src/hooks.ts
import type { BurgerContext } from 'burger-api';

export const onRequest = [/* ... */];
export const onError = (err: Error, ctx: BurgerContext) => {
    /* return a Response, or undefined to use the default */
};
```

Hook return contracts are enforced at compile time: `ForwardHook`
(`onRequest` / `beforeRoute`) returns `Response` (short-circuit), `undefined`
(continue), or an after-mapper `(res) => Response` applied to the eventual
response; `ResponseHook` (`afterRoute` / `mapResponse`) returns `Response`
(replace), a mapper, or `undefined`; `ErrorHook` (`onError`) returns
`Response` or `undefined`. Anything else fails to typecheck.

Global and plugin `afterRoute` / `mapResponse` run for **every** response:
matched routes, 404s, 405s, auto-OPTIONS, `onError`-rendered errors, pages,
assets, `/docs`, `/openapi.json`. Route-level response hooks run only for
their matched route. `ctx.set.headers` is always defined; array values (and
`set-cookie`) append.

Register `logger`, `security-headers`, `compression` and `server-timing` in
`onRequest`: it runs for every request, so their response mappers also cover
404, 405, validation errors and `onError` responses, and see the final status.
Register `csrf` and `ip-filter` in `onRequest` so rejected requests never reach
a route, and `health-check` there too so probes skip routing. Register
`webhook-signature` in `beforeRoute` of the webhook's own route.

## Plugins vs hooks

- Hooks: when code runs on a request  
- Plugins: extend the app (`src/plugins.ts`)

```ts
// src/plugins.ts
import type { PluginRegistrar } from 'burger-api';

export default (burger: PluginRegistrar) => {
    burger.usePlugin(/* official plugin */);
};
```

`PluginRegistrar` exposes only `usePlugin`, not the full `Burger` class
(no `serve`/`fetchHandler`/etc. in autocomplete here; those would re-enter
route compilation if called this early).

## Providers

```ts
// src/providers.ts
import type { ProviderRegistrar } from 'burger-api';

export default (burger: ProviderRegistrar) => {
    burger.provide('db', db, {
        onStop: async (db) => {
            await db.close();
        },
    });
};

// route
const db = ctx.services.db;
```

`onStop` runs once on graceful shutdown, in reverse registration order. A
failing cleanup is logged and the remaining cleanups still run.

Type `ctx.services.db` by augmenting `BurgerServices` in `src/types.ts`.

`ProviderRegistrar` exposes only `provide`, for the same reason.

`ctx.services` is one app-scoped object, shared by every request and frozen:
read from it, never assign. Per-request data belongs in a `transform` hook.

## Auth

Implemented through official **ecosystem plugins** under `ecosystem/plugins/` (JWT, session, API key, basic, OIDC). They use hooks + `config.ts`. Core is auth-agnostic.

```ts
// config.ts
import type { RouteConfig } from 'burger-api';

export default {
    auth: false,
    // or { required: true, roles: ['admin'] }
} satisfies RouteConfig;
```

`RouteConfig` declares `responseValidation?: 'off' | 'dev' | 'enforce'`
built in. Other keys (`satisfies` accepts any shape) compile as-is, but
reading them back via `ctx.config.auth` requires augmenting `RouteConfig`:

```ts
declare module 'burger-api' {
    interface RouteConfig {
        auth?: boolean | { required?: boolean; roles?: string[] };
    }
}
```

Put app-wide augmentations in `src/types.ts` (scaffolded for TS projects).
For the authenticated user, augment `BurgerAuthUser` (shared by `ctx.user`
and `ws.user`); use `BurgerContext` for your own request-scoped properties.

Per method: the default applies to every method, and an uppercase method
export overrides it for that method only (shallow merge, method wins):

```ts
// config.ts
export default { auth: false };                   // GET stays public
export const POST = { auth: { required: true } }; // POST requires a user
```

With an auth plugin registered, **WebSocket routes are gated too**: a public
WS route needs `config.ts` with `auth: false` under the ws dir; otherwise
the plugin default-denies the upgrade.

## Plugin Development

### Plugin interface

```typescript
interface Plugin {
    name: string;
    hooks?: GlobalHooks; // plugin scope: onRequest is allowed here, unlike route-level RouteHooks
}
```

`usePlugin()` also takes a factory, `() => Plugin | Promise<Plugin>`. A plugin
contributes hooks only; services come from `providers.ts`.

### Creating a plugin

```typescript
// ecosystem/plugins/my-plugin/my-plugin.ts
import type { Plugin, BurgerContext } from 'burger-api';

export interface MyPluginOptions {
    /* ... */
}

export function myPlugin(options: MyPluginOptions = {}): Plugin {
    return {
        name: 'my-plugin',
        hooks: {
            transform: {
                // Sets ctx.myField (augment BurgerContext to type it)
                myField: (ctx: BurgerContext) => {
                    return { value: 'data' };
                },
            },
            beforeRoute: (ctx: BurgerContext) => {
                // Auth checks, validation, etc.
            },
        },
    };
}
```

### Registering plugins

Register plugins in `src/plugins.ts`:

```typescript
// src/plugins.ts
import type { PluginRegistrar } from 'burger-api';
import { myPlugin } from '../ecosystem/plugins/my-plugin/my-plugin';

export default (burger: PluginRegistrar) => {
    burger.usePlugin(myPlugin({ /* options */ }));
};
```

### Plugin structure

```
ecosystem/plugins/<name>/
├── <name>.ts           # Plugin implementation
├── package.json        # Dependencies + peer deps
├── README.md           # Documentation + usage examples
└── test.ts             # (optional) Tests
```

### Available plugins

- `jwt-auth`: JWT authentication (HS256/384/512, RS256/384/512, ES256/384/512)
- `session`: Session management with memory, Redis or SQLite stores
- `api-key`: API key authentication via headers
- `basic-auth`: HTTP Basic authentication
- `oidc`: OpenID Connect authentication
- `env`: Environment variable validation
- `idempotency`: Safe retries: a repeated `Idempotency-Key` gets the saved response

## OpenAPI

- `openapi.config.ts`: auto-discovered convention file (metadata, endpoints, docs UI, docs auth)
- Swagger UI is the default docs UI (CDN-based, no npm dependency)
- Built-in docs protection via `docsAuth: { username, password }`: guards `/docs` and `/openapi.json`
- Per-route `openapi.ts` with per-method exports (override auto-generated responses)
- Zod and Standard JSON Schema validators (ArkType, ...) convert automatically; `mapJsonSchema` adds converters for others (Valibot)
- `/openapi.json`, `/docs` (configurable paths, can be disabled)

## CLI

```bash
burger-api create <name>             # also writes AGENTS.md and .mcp.json
burger-api dev | start               # dev: hot reload; start: production
burger-api build [file]              # --target bun|node|cloudflare|deno|vercel
burger-api build:exec [file]         # standalone executable
burger-api add <hook-or-plugin...>
burger-api generate route users      # alias: g; also ws, hook, plugin, client
burger-api inspect | doctor          # both take --json
burger-api skills install|list|available
burger-api list                      # alias: ls
```

`burger.build.ts` is build-time only (dirs, prefixes, debug). Debug output
turns on with `debug: true` in `new Burger({ ... })` or
`NODE_ENV=development` (which `burger-api dev` sets).

## MCP server

When the `burger-api` MCP server is connected (`.mcp.json` runs
`bunx @burger-api/mcp`), use it to check your work. `project_info`,
`list_routes` and `run_doctor` work any time. With `burger-api dev` running
(it writes `.burger/dev.json` and `.burger/dev.log`), `call_route` sends a
request to the local dev server, `get_dev_logs` shows startup errors and
crashes, and `get_openapi` returns the generated spec.

## Ecosystem layout

```
ecosystem/hooks/     # cors, logger, rate-limiter, ...
ecosystem/plugins/   # jwt, session, env, ...
ecosystem/skills/
```

## Client, streaming and testing helpers

- **OneType (typed client):** `burger-api generate client` writes `src/client.gen.ts`, then
  `onetype<Api>(url)` from `burger-api/client` calls the API with types
  from `schema.ts`. Declare `response` schemas so `data` is typed. Never edit
  `client.gen.ts`. See `references/client.md`.
- **SSE:** `burger-api/sse` exports `sse(ctx, source, options?)` and
  `event({ data, event, id, retry })`. `source` is an async iterable or a
  writer function `(stream) => void | Promise<void>`. See
  `references/streaming.md` for an AI chat example.
- **Testing:** `burger-api/testing` exports `createTestApp(burger)` for
  in-process requests through `fetchHandler()` with no port. See
  `references/testing.md`.

## Supported

- **WebSocket:** file-based router under `src/websocket/` (default `wsDir`; `ws.ts`/`hooks.ts`/`config.ts` convention files) plus programmatic `burger.websocket()`; CLI `generate ws <name>`, or opt in at `create` time via the WebSocket-routes prompt. Handlers get `ws.url` / `ws.query` for the upgrade URL, `ws.wildcardParams` mirrors `ctx.wildcardParams`, and HTTP handlers can fan out with `ctx.publish(topic, message)` (Bun; `ws.publish` does not echo to the publishing socket, `ctx.publish` reaches every subscriber). Messages for one socket are delivered in order and only after `open` finished; route matching uses HTTP specificity (static > param > wildcard). `ws.user` shares the `ctx.user` type via `BurgerAuthUser`.

## Legacy names (avoid in new code)

`BurgerRequest`, `Middleware` type, `beforeHandle`/`afterHandle`/`onResponse`, lifecycle `provide`, `globalMiddleware`, `burger.config.ts`, route `use.ts`/`webhook.ts`, lowercase schema `get`/`post` as primary pattern, group inheritance.

Prefer: `BurgerContext`, the six hook names, `burger.build.ts`, `config.ts`, uppercase method exports.

## References

- `references/routing.md`: routes, params, groups, pages, WebSocket
- `references/validation.md`: schemas, forms, coercion
- `references/hooks.md`: lifecycle hooks and plugins
- `references/openapi.md`: OpenAPI and the docs UI
- `references/streaming.md`: Server-Sent Events with `burger-api/sse`
- `references/client.md`: OneType, the typed frontend client in `burger-api/client`
- `references/testing.md`: in-process tests with `burger-api/testing`
- `references/cli.md`: CLI commands
