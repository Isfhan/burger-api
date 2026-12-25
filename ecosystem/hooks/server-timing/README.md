# Server Timing Hook

Adds a `Server-Timing` response header with the total request duration and
named spans recorded by handlers.

## Features

- `total` duration on every response through `onRequest`, including errors
  and `404`s
- Named spans with `startTime` / `endTime`
- `timing` helper for sync and async functions, recording when they throw
- Metric names sanitized to valid tokens
- Descriptions quoted and escaped, with no header injection
- Per-request state in a `WeakMap`, so nothing leaks between requests
- `enabled` option, global or per request

## Installation

```bash
burger-api add server-timing
```

## Usage

Wire the hook into `onRequest`. `onRequest` runs for every request, so the
header also covers `404`, `405`, validation error and `onError` responses.

```typescript
// src/hooks.ts
import { serverTiming } from '../ecosystem/hooks/server-timing/server-timing';

export const onRequest = [serverTiming()];
```

### Named spans

```typescript
// src/api/users/route.ts
import type { BurgerContext } from 'burger-api';
import {
    startTime,
    endTime,
} from '../../../../ecosystem/hooks/server-timing/server-timing';

export async function GET(ctx: BurgerContext): Promise<Response> {
    startTime(ctx, 'db', 'Users query');
    const users = await db.users.findMany();
    endTime(ctx, 'db');

    return Response.json(users);
}
```

### Time a function

`timing` works for sync and async functions. It returns the function's result
and records the span even when the function throws or rejects.

```typescript
import { timing } from '../../../../ecosystem/hooks/server-timing/server-timing';

export async function GET(ctx: BurgerContext): Promise<Response> {
    const users = await timing(ctx, 'db', () => db.users.findMany());
    return Response.json(users);
}
```

This produces a header like:

```
Server-Timing: total;dur=12.34, db;dur=3.21;desc="Users query"
```

### Enable per request

```typescript
export const onRequest = [
    serverTiming({
        enabled: (ctx) => ctx.headers.has('X-Debug-Timing'),
    }),
];
```

### Disable

```typescript
export const onRequest = [
    serverTiming({ enabled: process.env.NODE_ENV !== 'production' }),
];
```

## Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `enabled` | `boolean \| (ctx) => boolean` | `true` | Record timings for the request |

## API

| Export | Description |
|--------|-------------|
| `serverTiming(options?)` | Hook factory |
| `startTime(ctx, name, description?)` | Starts a named span |
| `endTime(ctx, name)` | Ends a named span and records its duration |
| `timing(ctx, name, fn)` | Times `fn`, sync or async, and returns its result |

## Notes

- The header contains `total` first, then the named spans in the order they
  ended. Durations are in milliseconds.
- If a response already has a `Server-Timing` header, the hook appends its
  metrics to it.
- Metric names are replaced with `-` where a character is not allowed in an
  HTTP token. An empty name becomes `metric`.
- Descriptions are wrapped in quotes. Quotes and backslashes are escaped, and
  control characters are replaced with spaces.
- The helper functions do nothing when the hook is not installed or is
  disabled for the request. `timing` still runs its function and returns the
  result.
- Timings can reveal internals such as database calls and cache behavior.
  Enable the hook only in trusted environments or restrict it with `enabled`.
