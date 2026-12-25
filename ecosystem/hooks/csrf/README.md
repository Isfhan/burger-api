# CSRF Hook

Rejects cross-site state-changing requests with `403 Forbidden`.
It uses the browser fetch metadata and `Origin` headers, not tokens.

## Features

- Safe methods (`GET`, `HEAD`, `OPTIONS`) pass
- Accepts `Sec-Fetch-Site: same-origin` and `Sec-Fetch-Site: none`
- Checks `Origin` against the request origin or an allow list
- Lets cookie-less non-browser clients through when both headers are missing
- Rejects `Origin: null`
- Checks every content type
- `skip` option for selected routes

## Installation

```bash
burger-api add csrf
```

## Usage

The hook is an `onRequest` hook. It runs before routing, so it protects every
route and unmatched paths too.

```typescript
// src/hooks.ts
import { csrf } from '../ecosystem/hooks/csrf/csrf';

export const onRequest = [csrf()];
```

### Allow another origin

```typescript
export const onRequest = [
    csrf({ origin: 'https://app.example.com' }),
];
```

### Allow several origins

```typescript
export const onRequest = [
    csrf({
        origin: ['https://app.example.com', 'https://admin.example.com'],
    }),
];
```

### Custom origin check

```typescript
export const onRequest = [
    csrf({
        origin: (origin, ctx) =>
            origin.endsWith('.example.com') &&
            ctx.headers.get('Host') === 'api.example.com',
    }),
];
```

### Skip webhooks

```typescript
export const onRequest = [
    csrf({
        skip: (ctx) =>
            new URL(ctx.url).pathname.startsWith('/api/webhooks/'),
    }),
];
```

Compare the path, never the whole URL: a caller can put any text in the query
string and skip the check.

## Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `origin` | `string \| string[] \| (origin, ctx) => boolean` | none | Extra origins accepted for state-changing requests |
| `skip` | `(ctx) => boolean` | none | Return `true` to skip the check for a request |

## Behavior

- `GET`, `HEAD` and `OPTIONS` always pass.
- For any other method:
  - `Sec-Fetch-Site: same-origin` and `Sec-Fetch-Site: none` pass.
  - With `Sec-Fetch-Site: cross-site` or `same-site`, only an origin listed in
    `origin` (or accepted by the `origin` function) passes.
  - Without `Sec-Fetch-Site`, the `Origin` header must match the request origin
    or an allowed origin.
  - If neither `Sec-Fetch-Site` nor `Origin` is present, the request passes
    only when it has no `Cookie` header. A request with cookies is rejected.
- `Origin: null` is always rejected.
- Requests are rejected by throwing an `HTTPError` with status `403`, so the
  normal `onError` path and error response apply.
- The content type is not checked. JSON, forms, text, multipart and every
  other body type are protected the same way.

## Behind a TLS proxy

The request origin comes from the request URL, never from `X-Forwarded-*`
headers. A TLS-terminating proxy usually forwards `http://` URLs, while
browsers send `https://` origins. List your public origin with `origin`:

```typescript
export const onRequest = [
    csrf({ origin: 'https://api.example.com' }),
];
```

The hook does not trust `X-Forwarded-Proto`, `X-Forwarded-Host` or
`Forwarded` by default.

## Notes

- WebSocket connections start with a `GET`, so this hook does not check them.
  Check `Origin` in the WebSocket route if it relies on cookies.
- This hook is not a replacement for authentication or authorization. It
  stops browser-driven cross-site requests that rely on cookies.
- State-changing clients without cookies, such as server-to-server API calls,
  are allowed when they send neither metadata header.
- If you use a custom `origin` function, keep it strict. It is called only
  after `Origin: null` and malformed origins are rejected.
