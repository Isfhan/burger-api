<div align="center">
  <a href="https://burger-api.com">
    <img src="https://github.com/user-attachments/assets/0d9b376e-1d89-479a-aa7f-e7ee3c6b2342" alt="BurgerAPI"/>
  </a>
</div>

<p align="center">
  <a href="https://www.npmjs.com/package/burger-api"><img src="https://img.shields.io/npm/v/burger-api?color=orange&label=version" alt="npm version" /></a>
  <a href="https://github.com/isfhan/burger-api/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
  <a href="https://bun.sh"><img src="https://img.shields.io/badge/Bun-1.4.4%2B-black?logo=bun" alt="Bun 1.4.4+" /></a>
</p>

**AI-native. Bun-fast. Type-safe.**

**burger-api** is a file-based API framework for Bun, for TypeScript and
JavaScript, built for you and your coding agent. Write routes as files,
validate with the schema library you like, and get OpenAPI docs for free.
Deploy to Bun, Node, Cloudflare Workers, Deno or Vercel.

Coding agents: read `node_modules/burger-api/dist/docs/README.md`. It matches
the installed version.

> **1.0.0-beta is a new BurgerAPI**, rewritten from the ground up. Coming from
> `0.9.7`? Read the [migration guide](https://burger-api.com/docs/migration).
> Getting an error? Update to the latest version first
> (`bun add burger-api@latest` and `bun add -g @burger-api/cli@latest`). Still
> broken? [Open an issue](https://github.com/isfhan/burger-api/issues).

## Get started

```bash
bunx @burger-api/cli create my-api
cd my-api
bun run dev
```

Or add it to an existing project:

```bash
bun add burger-api
```

Requires Bun 1.4.4+ (or Node 24.22.1+ with
[`@burger-api/node-server`](https://www.npmjs.com/package/@burger-api/node-server)).

## Example

```
src/
├── index.ts
└── api/
    └── users/
        ├── route.ts     # handlers
        └── schema.ts    # validation
```

```ts
// src/index.ts
import { Burger } from 'burger-api';

const app = new Burger({ apiDir: './src/api' });
app.serve(4000);
```

```ts
// src/api/users/schema.ts
import { z } from 'zod';

export const POST = {
    body: z.object({ name: z.string(), email: z.email() }),
};
```

```ts
// src/api/users/route.ts
import { defineRoute } from 'burger-api';
import { POST as PostSchema } from './schema';

export const POST = defineRoute(PostSchema, (ctx) => {
    const user = ctx.validated.body; // typed from schema.ts
    return Response.json({ created: user }, { status: 201 });
});
```

`POST /api/users` now validates the body, returns a clear `422` error when it
is wrong, and shows up in the docs at `/docs`.

## Built for coding agents

Every project is ready for coding agents from the first command:

- **`AGENTS.md`:** `burger-api create` writes the project rules agents read
  first: commands, layout and conventions.
- **Agent skill:** installed for Claude Code, Codex, OpenCode and other tools
  that read the agentskills.io format.
- **Docs in the package:** `node_modules/burger-api/dist/docs/` matches the
  version you installed, so agents stop guessing from old examples.
- **MCP server:** [`@burger-api/mcp`](https://www.npmjs.com/package/@burger-api/mcp)
  (set up in `.mcp.json` by `create`) lets agents see routes, OpenAPI, doctor
  results and dev logs, and call the local dev server.
- **One file, one job:** `route.ts`, `schema.ts`, `hooks.ts` and
  `config.ts` keep each concern in a predictable place.
- **Feedback agents can act on:** typed `ctx.validated`, startup errors that
  say how to fix the problem, and `burger-api doctor --json` /
  `inspect --json` for machine-readable checks.
- **Markdown docs:** every page at [burger-api.com](https://burger-api.com) is
  also available as Markdown, plus `llms.txt`.

## Features

- **File-based routing:** `[param]` and `[...]` wildcard folders; `HEAD`,
  `OPTIONS` and `405` handled for you.
- **Hooks:** `onRequest`, `transform`, `beforeRoute`, `afterRoute`,
  `mapResponse` and `onError`, global in `src/hooks.ts` or per route.
- **Validation:** any Standard Schema library (Zod, Valibot, ArkType) for body,
  form data, query, params, headers, cookies and responses. Errors follow RFC 9457.
- **OpenAPI 3.1:** generated from your routes and schemas, with Swagger UI,
  Scalar or Redoc.
- **Plugins and providers:** add hooks with
  `burger.usePlugin()`, share services with `burger.provide()` (with optional
  `{ onStop }` cleanup) and stop the server with `burger.stop()`.
- **WebSockets:** file-based routes under `src/websocket/`.
- **Server-Sent Events:** stream `text/event-stream` responses with `sse`
  from `burger-api/sse`.
- **TypeShake, the typed client:** call your API from a frontend with `typeshake` from
  `burger-api/client`, typed from your schemas.
- **Testing:** send requests through `fetchHandler()` with `createTestApp` from
  `burger-api/testing`.
- **Pages:** HTML pages and static assets under `src/pages/`.
- **Deploy anywhere:** `app.serve()` on Bun, `toFetchHandler(app)` for
  Cloudflare Workers, Deno and Vercel, and
  [`@burger-api/node-server`](https://www.npmjs.com/package/@burger-api/node-server)
  for Node.
- **JavaScript is first-class:** the same conventions in `.js` and `.mjs`.

## Server-Sent Events

`burger-api/sse` streams Server-Sent Events from a route handler. `sse(ctx,
source, options?)` returns a standard `Response` with `text/event-stream`.

```ts
// src/api/events/route.ts
import type { BurgerContext } from 'burger-api';
import { event, sse } from 'burger-api/sse';

export async function GET(ctx: BurgerContext) {
    return sse(ctx, async function* () {
        yield 'hello';
        yield event({ data: { count: 1 }, event: 'update', id: '1' });
    });
}
```

`source` can also be a writer function:

```ts
export async function POST(ctx: BurgerContext) {
    return sse(ctx, async (stream) => {
        await stream.send({ data: { ok: true } });
        await stream.comment('working');
        stream.close();
    });
}
```

A plain item in an iterable is one event's data. Use the `event({ data,
event, id, retry })` helper to set other fields. Non-string data is JSON
encoded, and multi-line data becomes several `data:` lines. Line breaks in
`event` or `id`, and NUL in `id`, throw instead of injecting an event.

### Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `heartbeat` | `false \| number` | `8` | Seconds between `: heartbeat` comments, which keep a quiet connection open. Keep it below the server's idle timeout (10 seconds on Bun). `false` turns it off. |
| `debug` | `boolean` | app debug or `NODE_ENV === 'development'` | Include the real source error message in the `error` event. |

### Notes

- When the client leaves, `stream.signal` aborts, the iterator's `return()` is
  called and the heartbeat timer is cleared.
- The stream respects backpressure and does not pull items faster than the
  client reads.
- A source error is logged and sent as `event: error`. Production sends a
  generic message; debug mode sends the real error message.
- `ctx.set` headers and cookies apply to the response. Compression skips event
  streams. Timeout hooks measure until the response starts, so they do not cut
  off a running stream.

## TypeShake: the typed client

`burger-api generate client` writes `src/client.gen.ts`, and `burger-api dev` keeps
it up to date. The frontend then gets types from your `schema.ts` files:

```ts
import { typeshake } from 'burger-api/client';
import type { Api } from '../../api/src/client.gen';

const api = typeshake<Api>('http://localhost:4000');

const { data, error } = await api.get('/api/users/:id', {
    params: { id: '1' },
});
if (error) console.error(error.title);
else console.log(data.name); // typed from the response schema
```

An error status does not throw: it comes back as `error`.

## Testing

`createTestApp` from `burger-api/testing` sends requests in process through
`fetchHandler()`, with no port. It accepts a `Burger` or a promise of one.

```ts
// test/app.test.ts
import { describe, it, expect } from 'bun:test';
import { Burger } from 'burger-api';
import { createTestApp } from 'burger-api/testing';

// File-based routes from src/api (e.g. src/api/users/route.ts)
const fileApp = createTestApp(new Burger({ apiDir: './src/api' }));

// Inline apiRoutes
const routesApp = createTestApp(
    new Burger({
        apiRoutes: [
            {
                path: '/api/health',
                handlers: { GET: () => Response.json({ ok: true }) },
            },
        ],
    })
);

describe('file routes', () => {
    it('creates a user', async () => {
        const res = await fileApp.post('/api/users', { name: 'Ada' });
        expect(res.status).toBe(201);
        expect(await fileApp.json<{ name: string }>(res)).toEqual({
            name: 'Ada',
        });
    });
});

describe('apiRoutes', () => {
    it('serves health', async () => {
        const res = await routesApp.get('/api/health');
        expect(res.status).toBe(200);
        expect(await routesApp.json<{ ok: boolean }>(res)).toEqual({
            ok: true,
        });
    });
});
```

`app.get(path, init?)`, `app.post` / `app.put` / `app.patch` / `app.delete(path,
body?, init?)` and `app.request(path, init?)` each return a real `Response`.
Plain objects and arrays are sent as JSON with `content-type: application/json`
(an explicit content type wins). `FormData`, strings, `Blob`, `URLSearchParams`
and other bodies are sent as is. `app.json<T>(response)` and `app.json<T>(path,
init?)` read JSON with a type.

## Ecosystem

Official hooks and plugins you can copy into your project with the CLI:

```bash
burger-api add cors logger rate-limiter jwt-auth
```

- **Hooks:** cors, logger, rate-limiter (memory, Redis or SQLite store), cache,
  compression, security-headers, timeout, body-size-limiter, csrf, ip-filter,
  server-timing, health-check, webhook-signature
- **Plugins:** jwt-auth, api-key, basic-auth, session (memory, Redis or SQLite
  store), oidc, env, idempotency

## Documentation

- **Docs:** [burger-api.com](https://burger-api.com)
- **CLI:** [`@burger-api/cli`](https://www.npmjs.com/package/@burger-api/cli)
- **Changelog:** [CHANGELOG.md](https://github.com/isfhan/burger-api/blob/main/packages/burger-api/CHANGELOG.md)

## License

[MIT](https://github.com/isfhan/burger-api/blob/main/LICENSE)
