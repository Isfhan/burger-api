# Testing Reference

## In-process test helper

`createTestApp(burger)` from `burger-api/testing` sends requests through
`fetchHandler()` with no port. It accepts a `Burger` or a promise of one and
returns a helper that always resolves to a real `Response`.

```ts
import { createTestApp } from 'burger-api/testing';

const app = createTestApp(new Burger({ apiDir: './src/api' }));
const res = await app.get('/api/users?page=1');
```

Methods:

| Method | Body |
|--------|------|
| `app.get(path, init?)` | none |
| `app.post(path, body?, init?)` | plain object or array as JSON; other bodies as is |
| `app.put(path, body?, init?)` | same |
| `app.patch(path, body?, init?)` | same |
| `app.delete(path, body?, init?)` | same |
| `app.request(path, init?)` | full `RequestInit` control |
| `app.json<T>(response)` | parse a response body as `T` |
| `app.json<T>(path, init?)` | GET a path and parse its JSON body |

Plain objects and arrays get `content-type: application/json` unless `init`
sets a content type. `FormData`, strings, `Blob`, `URLSearchParams` and other
body types are sent as is.

## Full example with bun:test

```ts
// test/app.test.ts
import { describe, it, expect } from 'bun:test';
import { Burger } from 'burger-api';
import { createTestApp } from 'burger-api/testing';

// File-based routes from src/api, for example src/api/users/route.ts:
// export async function POST(ctx) {
//     const body = await ctx.json();
//     return Response.json({ name: body.name }, { status: 201 });
// }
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

## Notes

- The app is prepared once; concurrent and later requests reuse the same
  `fetchHandler()`.
- Startup errors reject the request instead of sticking; the next call retries.
- Everything runs in process, so tests work on Bun, Node and WinterCG runtimes
  without opening a port.
