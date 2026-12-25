# Idempotency Hook

Makes state-changing requests idempotent with an `Idempotency-Key` header. The
first request runs. A repeat with the same key gets the saved status, headers
and body with `Idempotency-Replayed: true`.

## Features

- First request runs; repeats replay the saved response
- Same key with a different method, path or body gets `422`
- Same key while the first request still runs gets `409` with `Retry-After`
- 5xx responses and thrown errors are not saved and release the key
- `Set-Cookie` is never saved
- Per-caller scoping using `ctx.user`, then `Authorization` and `Cookie`
- Key length and visible ASCII validation
- Maximum saved body size with pass-through for larger or streaming responses
- Async store interface with atomic `begin`; bounded expiring memory store

## Installation

```bash
burger-api add idempotency
```

## Usage

Wire it into `beforeRoute` so it runs after auth (`transform`) and after body
validation, before the handler.

```typescript
// src/hooks.ts
import { idempotency } from '../ecosystem/hooks/idempotency/idempotency';

export const beforeRoute = [idempotency()];
```

Clients send a key with `POST` or `PATCH`:

```bash
curl -X POST http://localhost:3000/api/orders \
  -H "Idempotency-Key: 6f1c3a90-7d1d-4fc4-a6b4-9b1b4f7c2a11" \
  -H "Content-Type: application/json" \
  -d '{"sku":"burger","qty":1}'
```

The first response is normal. A retry with the same key and same method, path
and body returns the saved response and adds `Idempotency-Replayed: true`.

### Custom options

```typescript
export const beforeRoute = [
    idempotency({
        ttl: 3600,
        header: 'Idempotency-Key',
        required: true,
        methods: ['POST', 'PATCH'],
        maxBodySize: 1048576,
        scope: (ctx) => ctx.headers.get('X-Tenant') ?? 'default',
    }),
];
```

## Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `store` | `IdempotencyStore` | new `MemoryIdempotencyStore()` | Storage for pending and saved responses |
| `ttl` | `number` | `86400` | Lifetime of a key in seconds |
| `header` | `string` | `'Idempotency-Key'` | Header carrying the client key |
| `required` | `boolean` | `false` | Reject requests in `methods` that lack the header with `400` |
| `methods` | `string[]` | `['POST', 'PATCH']` | Methods that participate; other methods pass through |
| `scope` | `(ctx) => string` | caller scope below | Build the caller scope |
| `maxBodySize` | `number` | `1048576` | Largest response body stored, in bytes |

## Responses

| Situation | Result |
|-----------|--------|
| First request with a key | Handler runs; response is saved if it is not 5xx |
| Repeat with same key and same fingerprint | Saved status, headers and body plus `Idempotency-Replayed: true` |
| Same key, different method, path or body | `422` |
| Same key while the first request still runs | `409` with `Retry-After` |
| Handler returns `5xx` | Response sent, not saved, key released |
| Handler throws | Error response sent, not saved, key released |
| Saved body larger than `maxBodySize` or streaming | Response passed through, not saved, key released |
| Missing key, `required: false` | Handler runs normally |
| Missing key, `required: true` | `400` |
| Key empty, over 255 characters or not visible ASCII | `400` |

Saved headers never include `Set-Cookie`. The first response keeps its own
cookies; a replay does not send them.

## Caller scope

The store key combines the caller scope and the client key. One user can never
receive another user's saved response.

- If an auth plugin set `ctx.user`, the default scope is a stable hash of the
  user object.
- Otherwise the default scope is a hash of the `Authorization` and `Cookie`
  headers.
- Without a user or either header, all anonymous callers share one scope.
  Send `Authorization`, `Cookie`, or use the `scope` option to separate them.

## Store interface

The default store is in memory, per server instance, with bounded size and
expiry. For multiple instances, implement the async `IdempotencyStore` with a
shared backend such as Redis or a database.

```typescript
interface IdempotencyStore {
    begin(key: string, fingerprint: string, ttl: number): Promise<IdempotencyBeginResult>;
    complete(key: string, response: IdempotencyStoredResponse, ttl: number): Promise<void>;
    release(key: string): Promise<void>;
}
```

`begin` must be atomic: checking the key and claiming it for this request is
one operation. Return:

- `{ state: 'started' }` and reserve the key when it is new or expired.
- `{ state: 'replay', response }` when a completed response exists for the same fingerprint.
- `{ state: 'pending' }` when the same fingerprint is still running.
- `{ state: 'conflict' }` when the key exists with a different fingerprint.

`complete` saves the response and `release` deletes the pending claim. `ttl` is
in seconds. The default `MemoryIdempotencyStore` has `maxEntries` (default
`1000`), evicts the oldest completed entry when full, and drops expired keys.

## Hook order

Idempotency is a `beforeRoute` hook.

- Auth plugins run in `transform`, before `beforeRoute`. Rejected auth
  requests get `401` before the key is checked, and are not saved. Valid auth
  sets `ctx.user`, so the default scope uses the authenticated user.
- Body validation runs before `beforeRoute`. A validation failure gets `422`
  before a key is claimed, so it is not saved; a retry with a corrected body
  starts fresh.
- Rate limiting in `onRequest` runs before idempotency, so replayed responses
  count toward the limit.
- When both are in `beforeRoute`, put `rateLimit()` before `idempotency()` to
  count replays, or after it to let replays skip the limiter.
- The hook reads the request body to fingerprint the method, path and body.
  The body remains readable in the handler through `ctx.json()`, `ctx.text()`
  and `ctx.arrayBuffer()`.
- The response is saved from the handler response. Later `mapResponse` or
  `onRequest` response hooks can still add headers to the live response and to
  replays.

## Notes

- Keys are stored scoped per caller. Changing `scope` changes the stored keys.
- The memory store resets on restart. Use a persistent shared store to keep
  replays across restarts and servers.
- Streaming responses with `text/event-stream`, `multipart/x-mixed-replace` or
  `Transfer-Encoding`, and bodies over `maxBodySize`, pass through and release
  the key.
- Thrown errors release the key before the error response is rendered, even
  when an `onError` hook handles the error.
- Response bodies are buffered once to save them. Keep handlers that return
  very large or unbounded streams out of idempotent routes or raise
  `maxBodySize` only as needed.
