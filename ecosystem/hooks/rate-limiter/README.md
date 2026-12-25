# Rate Limiter Hook

Limits how many requests each client makes per time window.
It counts in memory by default and returns `429 Too Many Requests` when the
limit is exceeded. Optional Redis and SQLite stores share limits across
processes and servers.

## Features

- Per-client counters keyed by socket IP, API key, or a custom key
- `X-RateLimit-*` headers on responses and `Retry-After` on `429`
- Skip failed or successful requests
- Custom `429` handler
- Shared stores: Redis (several servers) and SQLite (Bun, shared file)
- Store failures can allow or deny requests, without leaking the error

## Installation

```bash
burger-api add rate-limiter
```

This copies `rate-limiter.ts` and the optional `redis-store.ts` and
`sqlite-store.ts` files. The main file never imports the store files, so apps
that keep the default memory store run unchanged on Node and Cloudflare
Workers; import a store file only when you use it.

## Usage

Recommended stage: `onRequest`. It runs before routing, so unknown paths
(`404`s) and pages are limited too, and the `429` is sent before any route
work. `beforeRoute` (global or a route's `hooks.ts`) also works when you only
want to limit matched routes.

```typescript
// src/hooks.ts
import { rateLimit } from '../ecosystem/hooks/rate-limiter/rate-limiter';

export const onRequest = [
    rateLimit(), // 100 requests per minute per client
];
```

### Custom limits

```typescript
export const onRequest = [
    rateLimit({ windowMs: 15 * 60 * 1000, maxRequests: 50 }),
];
```

### Limit by API key

```typescript
export const onRequest = [
    rateLimit({
        keyGenerator: (ctx) =>
            ctx.headers.get('X-API-Key') || ctx.ip || 'anonymous',
    }),
];
```

### Route-specific limit

```typescript
// src/api/auth/login/hooks.ts
import { rateLimit } from '../../../../ecosystem/hooks/rate-limiter/rate-limiter';

export const beforeRoute = [
    rateLimit({ windowMs: 15 * 60 * 1000, maxRequests: 5 }),
];
```

### Custom `429` response

```typescript
export const onRequest = [
    rateLimit({
        handler: () =>
            Response.json(
                { error: 'Rate limit exceeded', retryAfter: 60 },
                { status: 429 }
            ),
    }),
];
```

## Shared stores

Use the in-memory store (the default) for one process and simple setups.
Counters reset on restart and each process has its own counters.

Use Redis when several servers or processes must share one limit, especially
across machines. Use SQLite when several processes on one machine can share a
database file (Bun only, since it uses `bun:sqlite`).

When several servers run behind a proxy, give every server the same Redis
URL and `prefix`, or the same SQLite `path` and `prefix`, so they share one
limit. Set `trustProxy: true` only when the proxy overwrites
`X-Forwarded-For` on every request.

### Redis store

Requires Bun's built-in Redis client (Redis 7.2+) or an existing client.
Expiry is set by Redis; keys are never left without a TTL.

```typescript
// src/hooks.ts
import { rateLimit } from '../ecosystem/hooks/rate-limiter/rate-limiter';
import { redisStore } from '../ecosystem/hooks/rate-limiter/redis-store';

export const onRequest = [
    rateLimit({
        maxRequests: 100,
        store: redisStore({
            url: process.env.REDIS_URL,
            prefix: 'myapp:rate-limit:',
        }),
    }),
];
```

Pass an existing client with `client`. The store only needs a small
interface:

```typescript
interface RedisRateLimitClient {
    eval(
        script: string,
        numkeys: number,
        ...keysAndArgs: (string | number)[]
    ): Promise<unknown>;
}
```

Bun's `RedisClient` and `ioredis` match this interface. For `node-redis`,
adapt the EVAL call:

```typescript
const client = {
    eval: (script: string, numkeys: number, ...args: (string | number)[]) =>
        nodeRedis.eval(script, {
            keys: args.slice(0, numkeys).map(String),
            arguments: args.slice(numkeys).map(String),
        }),
};

const store = redisStore({ client, prefix: 'myapp:rate-limit:' });
```

The store runs one Lua script with `EVAL`: it runs `INCR`, reads `PTTL`, and
sets `PEXPIRE` on the first hit, all atomically in one round trip. A key is
therefore never observed without an expiry. This also avoids needing a
transaction pipeline in the client.

### SQLite store

Uses `bun:sqlite` with WAL mode and `busy_timeout`, so several store instances
or processes can share one file. Each hit is one atomic `UPSERT` with
`RETURNING`. Expired rows are removed in bounded batches through an index on
the reset time.

```typescript
// src/hooks.ts
import { rateLimit } from '../ecosystem/hooks/rate-limiter/rate-limiter';
import { sqliteStore } from '../ecosystem/hooks/rate-limiter/sqlite-store';

const store = sqliteStore({
    path: './rate-limit.sqlite',
    prefix: 'myapp:',
});

export const onRequest = [
    rateLimit({ maxRequests: 100, store }),
];
```

Call `store.close()` on shutdown. On Windows, close the store before deleting
the database file. Pass an existing `bun:sqlite` `Database` with `client` to
share a connection.

### Store interface

```typescript
interface RateLimitStore {
    hit(
        key: string,
        windowMs: number
    ): Promise<{ count: number; resetAt: number }>;
    decrement?(key: string, resetAt: number): Promise<void> | void;
}
```

`hit` must be atomic. `decrement` must change nothing when the window that ends at
`resetAt` is over. It is optional and used by
`skipFailedRequests` / `skipSuccessfulRequests` to undo one hit; the bundled
Redis and SQLite stores implement it. Keys passed to the store are already
hashed with SHA-256 and include the store's `prefix`.

### Store failures

If a custom store throws or rejects, `onStoreError` decides what happens:

- `'allow'` (default): the request continues without counting.
- `'deny'`: the request is answered with the limit handler (default `429`).

The error is logged at most once per minute and is never sent to the client.

## Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `windowMs` | `number` | `60000` | Window length in milliseconds |
| `maxRequests` | `number` | `100` | Requests allowed per window |
| `keyGenerator` | `(ctx) => string` | client IP | Build the client key |
| `trustProxy` | `boolean` | `false` | Use `X-Forwarded-For` / `X-Real-IP` for the key |
| `handler` | `(ctx) => Response` | JSON `429` | Response when the limit is exceeded |
| `skipFailedRequests` | `boolean` | `false` | Do not count `4xx`/`5xx` responses |
| `skipSuccessfulRequests` | `boolean` | `false` | Do not count `2xx` responses |
| `store` | `RateLimitStore` | in memory | Shared counter store |
| `onStoreError` | `'allow' \| 'deny'` | `'allow'` | What to do when a custom store fails |

`sqliteStore(options)`: `path` (default `":memory:"`), `client` (existing
`Database`), `prefix` (default `"rate-limit:"`). Returns the store plus
`close()`.

`redisStore(options)`: `url`, `client`, `prefix` (default `"rate-limit:"`),
`timeout` (milliseconds to wait for an answer, default `1000`). When Redis does not
answer, commands fail at once for 5 seconds instead of holding up every request,
and the store reconnects by itself.
Returns the store plus `close()`, which closes only a client the store
created.

## How clients are identified

| Setup | Key used |
|-------|----------|
| Default | `ctx.ip`, the socket peer address |
| `trustProxy: true` | First `X-Forwarded-For` entry, then `X-Real-IP`, then `ctx.ip` |
| `keyGenerator` given | Whatever it returns |
| No identity available | One shared bucket for all such requests, with a one-time warning |

Behind a reverse proxy, `ctx.ip` is the proxy's address, so every client
shares one bucket. Set `trustProxy: true` only when the proxy overwrites
`X-Forwarded-For` on every request; otherwise clients can spoof the header to
bypass the limit.

Keys are hashed with SHA-256 before they are stored.

## Response headers

Every response that passes through the hook carries `X-RateLimit-Limit`,
`X-RateLimit-Remaining`, and `X-RateLimit-Reset` (a Unix timestamp in
seconds). A `429` also carries `Retry-After`.

## Notes

- The default store is in memory: counters reset on restart and each server
  instance has its own counters.
- Memory expired records are cleaned up every minute; memory still grows with
  the number of unique clients.
- Combine with an auth plugin for keys that do not depend on IP.
