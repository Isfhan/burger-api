# Health Check Hook

Serves liveness and readiness endpoints for health probes.

## Features

- `GET` and `HEAD` liveness endpoint, always `200`
- Readiness endpoint returns `200` only when all checks pass and the app is not stopping, else `503`
- Checks run in parallel, each with its own timeout
- JSON body lists each check name with `ok` or `fail`, never error text
- `Cache-Control: no-store` on every response

## Installation

```bash
burger-api add health-check
```

## Usage

The hook must be in `onRequest` so it answers before routing. It uses the
app's per-app stopping state, so `app.stop()` or a termination signal makes
`/readyz` return `503` during the shutdown delay.

```typescript
// src/hooks.ts
import { healthCheck } from '../ecosystem/hooks/health-check/health-check';

export const onRequest = [
    healthCheck({
        checks: {
            db: async () => db.ping(),
            cache: () => cache.isConnected(),
        },
    }),
];
```

`GET /livez` returns `200` with `{ "status": "ok", "checks": {} }`.

`GET /readyz` returns a body like:

```json
{ "status": "ok", "checks": { "db": "ok", "cache": "fail" } }
```

The status is `503` when any check fails or the app is stopping.

## Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `live` | `string` | `'/livez'` | Path for the live endpoint |
| `ready` | `string` | `'/readyz'` | Path for the ready endpoint |
| `checks` | `Record<string, (ctx) => boolean \| Promise<boolean>>` | `{}` | Named readiness checks |
| `timeout` | `number` | `5000` | Per-check timeout in milliseconds |

## Notes

- Requests to the health paths with methods other than `GET` and `HEAD` get `405` with `Allow: GET, HEAD`.
- A check that throws, rejects or times out is reported as `fail`; the error message is never included in the response.
- `live` returns `200` even while the app is stopping.
