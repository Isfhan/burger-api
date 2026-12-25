# Idempotency Plugin

Makes state-changing requests idempotent with an `Idempotency-Key` header. The
first request runs. A repeat with the same key gets the saved status, headers
and body with `Idempotency-Replayed: true`.

## Features

- First request runs; repeats replay the saved response
- Same key with a different method, path or body gets `422`
- Same key while the first request still runs gets `409` with `Retry-After`
- 5xx responses and thrown errors are not saved and release the key
- `Set-Cookie` is never saved
- Per-caller scoping using `ctx.user`, then `Authorization` and `X-API-Key`
- Key length and visible ASCII validation
- Maximum saved body size with pass-through for larger or streaming responses
- Async store interface with atomic `begin`; bounded expiring memory store

## Installation

```bash
burger-api add idempotency
```

## Usage

```typescript
// src/plugins.ts
import type { PluginRegistrar } from 'burger-api';
import { idempotency } from '../ecosystem/plugins/idempotency/idempotency';

export default function (burger: PluginRegistrar) {
    burger.usePlugin(idempotency());
}
```

It only acts on requests that send an `Idempotency-Key` header.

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
burger.usePlugin(
    idempotency({
        ttl: 3600,
        methods: ['POST'],
        // Include something only this caller has.
        scope: (ctx) => String(ctx.user?.id),
    })
);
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

- If an auth plugin set `ctx.user`, the scope is its `id` or `sub`, or the whole
  user object when it has neither.
- Otherwise it is a hash of the `Authorization` and `X-API-Key` headers, together with
  the cookies. Cookies alone are not enough, because different visitors can have the
  same ones. With cookie sessions, set `ctx.user` or the `scope` option.
- Without any of these, nothing is saved and the request just runs, with one
  warning in the log. If your app identifies callers another way, set the `scope`
  option. Never return the same scope for different callers: they would get each
  other's saved responses.

## Store interface

The default store is in memory, per server instance, with bounded size and
expiry. For multiple instances, implement the async `IdempotencyStore` with a
shared backend such as Redis or a database.

```typescript
interface IdempotencyStore {
    begin(key: string, fingerprint: string, ttl: number): Promise<IdempotencyBeginResult>;
    complete(key: string, claim: string, response: IdempotencyStoredResponse, ttl: number): Promise<void>;
    release(key: string, claim: string): Promise<void>;
}
```

`begin` must be atomic: checking the key and claiming it for this request is
one operation. Return:

- `{ state: 'started', claim }`, with a unique `claim`, and reserve the key when it is new or expired.
- `{ state: 'replay', response }` when a completed response exists for the same fingerprint.
- `{ state: 'pending' }` when the same fingerprint is still running.
- `{ state: 'conflict' }` when the key exists with a different fingerprint.

`complete` saves the response and `release` deletes the claim. Both must do nothing
when `claim` no longer owns the key. `ttl` is in seconds.

The memory store keeps `maxEntries` saved responses (default `1000`) and drops the
oldest when there are more. Running requests do not count and are never dropped.

## Order

- Auth plugins and body validation run first. A rejected request never reaches the
  key, and a repeat is only answered after auth passed again.
- Rate limiting in `onRequest` counts repeats too.
- The handler can still read the body with `ctx.json()`, `ctx.text()` and
  `ctx.arrayBuffer()`.

## Notes

- Keys are stored scoped per caller. Changing `scope` changes the stored keys.
- The memory store resets on restart. Use a persistent shared store to keep
  replays across restarts and servers.
- Streaming responses with `text/event-stream`, `multipart/x-mixed-replace` or
  `Transfer-Encoding`, and bodies over `maxBodySize`, pass through and release
  the key.
- Thrown errors release the key, also when an `onError` hook handles them.
- A retry must send exactly the same bytes. A multipart form built again gets a new
  boundary, so it counts as a different request (`422`).
- Response bodies are buffered once to save them. Keep handlers that return
  very large or unbounded streams out of idempotent routes or raise
  `maxBodySize` only as needed.
