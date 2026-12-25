# Session Plugin

Cookie sessions: loads and saves `ctx.session` for you.
It reads the session ID from a cookie and loads session data from a
configurable store. Whatever your handler writes to `ctx.session` is persisted.

## Features

- Cookie-based sessions, created lazily (no store entry or cookie until a
  handler writes data)
- Configurable session store (in-memory, Redis, SQLite, or your own)
- Bundled Redis and SQLite stores for multiple servers or processes
- HMAC-signed session IDs
- Session ID rotation whenever session data changes (login/logout)
- Configurable cookie options (Secure, HttpOnly, SameSite, ...)
- Typed `ctx.session` (ships a `BurgerContext` augmentation)
- Session IDs are never logged; regeneration and logout delete the old entry

## Installation

```bash
burger-api add session
```

This copies `session.ts`, the optional `redis-store.ts` and
`sqlite-store.ts` files, and the README. The main plugin never imports the
store files, so apps that use the default memory store run unchanged on Node
and Cloudflare Workers; import a store file only when you use it.

Or manually copy to `ecosystem/plugins/session/`.

## Usage

Register the plugin in `src/plugins.ts`:

### Basic usage (in-memory store)

```typescript
// src/plugins.ts
import type { PluginRegistrar } from "burger-api";
import { session } from "../ecosystem/plugins/session/session";

export default function (burger: PluginRegistrar) {
  burger.usePlugin(session({
    secret: process.env.SESSION_SECRET, // long random string
  }));
}
```

### Session lifecycle

| Handler does | Result |
|--------------|--------|
| Never touches `ctx.session` (no cookie) | Nothing: no store entry, no `Set-Cookie` |
| `ctx.session = { userId: "42" }` | New session stored, `Set-Cookie` issued |
| Mutates an existing session (`ctx.session.cart = [...]`) | Data saved; ID rotated (new `Set-Cookie`) unless `regenerateOnAuth: false` |
| Reads without changing | Nothing written |
| `ctx.session = undefined` | Session destroyed, cookie expired |

### Login / logout / protected route

By default **every route requires an existing session** (the plugin's
`transform` stage throws `401 Session required` when there is none). Mark
routes that must work without a session (at least the login route) with
`auth: false`:

```typescript
// src/api/login/config.ts
export default { auth: false };
```

```typescript
// src/api/login/route.ts
import type { BurgerContext } from "burger-api";

export async function POST(ctx: BurgerContext) {
  const { username } = await ctx.json();
  // ...verify credentials...
  ctx.session = { userId: "42", username }; // persisted + cookie issued
  return Response.json({ ok: true });
}
```

```typescript
// src/api/logout/route.ts
import type { BurgerContext } from "burger-api";

export async function POST(ctx: BurgerContext) {
  ctx.session = undefined; // destroyed + cookie expired
  return Response.json({ ok: true });
}
```

> **A session existing is not authentication.** The default check only
> proves the client holds a valid session cookie; a session can hold a cart
> or preferences for an anonymous visitor. To require a **logged-in user**,
> check the field your login handler sets:

```typescript
// src/api/profile/hooks.ts
import type { BurgerContext } from "burger-api";
import { UnauthorizedError } from "burger-api";

export const beforeRoute = (ctx: BurgerContext) => {
  if (!ctx.session?.userId) {
    throw new UnauthorizedError("Login required");
  }
};
```

```typescript
// src/api/profile/route.ts
import type { BurgerContext } from "burger-api";

export async function GET(ctx: BurgerContext) {
  return Response.json({ userId: ctx.session?.userId });
}
```

### Roles

Sessions have no roles concept. A route whose `config.auth` lists `roles`
**fails closed**: after the session check the plugin responds `403`, never
letting the request through. Enforce authorisation with a route hook that
inspects fields your login handler put in `ctx.session`.

### When the check runs

The session is loaded and required in the plugin's `transform` stage: after
routing (so the route's `config.auth` is known) but **before validation and
body parsing**. An unauthenticated request therefore gets `401` instead of a
`422` that lists the expected schema fields or a `400` from parsing its body.
The request is rejected before it can reach either. `auth: false` routes skip
the check but still get `ctx.session` when a valid session cookie is present.

## Stores

Use the in-memory store (the default) for development and single-process
apps. Sessions stay in one process and are lost on restart.

Use Redis when several servers or processes must share sessions, especially
across machines. Redis expires entries with its own TTL.

Use SQLite when several processes on one machine can share a database file
(Bun only, since it uses `bun:sqlite`). The store uses WAL mode and a busy
timeout, rejects and deletes expired rows on read, and removes expired rows
in bounded batches.

When several servers run behind a proxy, they must use the same shared store
(same Redis URL and `prefix`, or the same SQLite `path` and `prefix`). They
should also use the same `secret`, set `secure: true` on HTTPS, and run behind
a proxy that overwrites forwarded headers; the session cookie is a host-only
cookie by default.

### Redis store

Requires Bun's built-in Redis client (Redis 7.2+) or an existing client.
Expiry is handled by Redis with `PX`; destroy deletes the key. Session IDs are
never logged.

```typescript
// src/plugins.ts
import type { PluginRegistrar } from "burger-api";
import { session } from "../ecosystem/plugins/session/session";
import { redisStore } from "../ecosystem/plugins/session/redis-store";

export default function (burger: PluginRegistrar) {
  burger.usePlugin(session({
    secret: process.env.SESSION_SECRET,
    store: redisStore({
      url: process.env.REDIS_URL,
      prefix: "myapp:session:",
    }),
  }));
}
```

Pass an existing client with `client`. The store only needs a small
interface:

```typescript
interface RedisSessionClient {
    get(key: string): Promise<string | null>;
    set(
        key: string,
        value: string,
        px: "PX",
        milliseconds: number
    ): Promise<unknown>;
    del(key: string): Promise<unknown>;
}
```

Bun's `RedisClient` and `ioredis` match this interface. For `node-redis`,
adapt the calls:

```typescript
const client = {
    get: (key: string) => nodeRedis.get(key),
    set: (key: string, value: string, _px: "PX", ms: number) =>
        nodeRedis.set(key, value, { PX: ms }),
    del: (key: string) => nodeRedis.del(key),
};

const store = redisStore({ client, prefix: "myapp:session:" });
```

### SQLite store

```typescript
// src/plugins.ts
import type { PluginRegistrar } from "burger-api";
import { session } from "../ecosystem/plugins/session/session";
import { sqliteStore } from "../ecosystem/plugins/session/sqlite-store";

const store = sqliteStore({
  path: "./sessions.sqlite",
  prefix: "myapp:",
});

export default function (burger: PluginRegistrar) {
  burger.usePlugin(session({
    secret: process.env.SESSION_SECRET,
    store,
  }));
}
```

Call `store.close()` on shutdown. On Windows, close the store before deleting
the database file. Pass an existing `bun:sqlite` `Database` with `client` to
share a connection.

### With custom store

```typescript
// src/plugins.ts
import type { PluginRegistrar } from "burger-api";
import { session, type SessionStore } from "../ecosystem/plugins/session/session";

// Implement your own store (Redis example, pseudo-client `redis`)
const redisStore: SessionStore = {
  async get(id) {
    const data = await redis.get(`session:${id}`);
    return data ? JSON.parse(data) : null;
  },
  async set(id, data, maxAge) {
    await redis.setex(`session:${id}`, maxAge ?? 86400, JSON.stringify(data));
  },
  async destroy(id) {
    await redis.del(`session:${id}`);
  },
};

export default function (burger: PluginRegistrar) {
  burger.usePlugin(session({
    secret: process.env.SESSION_SECRET,
    store: redisStore,
    maxAge: 86400, // 24 hours
  }));
}
```

## Configuration options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `cookie` | `string` | `"session_id"` | Cookie name for session ID |
| `maxAge` | `number` | `86400` | Max session age in seconds (24h) |
| `store` | `SessionStore` | `MemorySessionStore` | Session store |
| `secure` | `boolean` | `true` (prod) | Use secure cookies |
| `path` | `string` | `"/"` | Cookie path |
| `domain` | `string` | - | Cookie domain |
| `sameSite` | `string` | `"lax"` | SameSite cookie attribute |
| `secret` | `string` | - | Secret for signing session IDs (warns in production when missing) |
| `regenerateOnAuth` | `boolean` | `true` | Rotate the session ID whenever session data changes |

`sqliteStore(options)`: `path` (default `":memory:"`), `client` (existing
`Database`), `prefix` (default `"session:"`). Returns the store plus `close()`.

`redisStore(options)`: `url`, `client`, `prefix` (default `"session:"`),
`timeout` (milliseconds to wait for an answer, default `1000`). When Redis does not
answer, commands fail at once for 5 seconds instead of holding up every request,
and the store reconnects by itself.
Returns the store plus `close()`, which closes only a client the store
created. Both stores default `maxAge` to 86400 seconds when `store.set` is
called without one.

## Session store interface

```typescript
interface SessionStore {
  get(id: string): Promise<Record<string, unknown> | null>;
  set(id: string, data: Record<string, unknown>, maxAge?: number): Promise<void>;
  destroy(id: string): Promise<void>;
}
```

The store owns expiry: `get` returns `null` for expired sessions. Rotation and
logout call `destroy` for the old ID, so the old entry is removed.

## Route configuration

| `config.ts` | Behavior |
|-------------|----------|
| (none) / `auth: true` | Session required (401 without one) |
| `auth: false` or `auth: { required: false }` | No session required; `ctx.session` is still loaded when present |

## Context properties

`ctx.session` is typed as `Record<string, unknown> | undefined` by the
plugin's `declare module "burger-api"` augmentation, so no casts are needed.

## Error responses

- **401 Unauthorized**: `Session required`, no valid session on a route
  without `auth: false`
- **403 Forbidden**: the route lists `auth.roles` (sessions have no roles, so
  the plugin fails closed)

## Security notes

- Always use `secret` in production to sign session IDs
- Use `secure: true` in production (HTTPS required)
- Use `sameSite: "strict"` for sensitive operations
- Use Redis or SQLite for production when more than one process serves
  traffic (the in-memory store is per-process and lost on restart)
- Set an appropriate `maxAge` for your use case; the bundled stores expire
  sessions and remove expired rows
- Session IDs are random 256-bit values and are never logged
