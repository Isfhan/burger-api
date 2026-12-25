# OneType (Typed Client) Reference

OneType is the typed client in `burger-api/client`. It calls your API with full
types. Paths, params, query, body and response come from the route's
`schema.ts`, so a wrong name is a type error in the frontend.

## Setup

1. Write the API types (once per project):

   ```bash
   burger-api generate client
   ```

   This creates `src/client.gen.ts`. Commit it, and never edit it.
   `burger-api dev` updates it when you add, move or remove routes. Without
   `dev`, run the command again. Schema changes need no update.

2. Add `burger-api` to the frontend and create the client:

   ```ts
   import { onetype } from 'burger-api/client';
   import type { Api } from '../../api/src/client.gen';

   export const api = onetype<Api>('http://localhost:4000');
   ```

   Use `import type`, so no server code reaches the browser. The frontend must be
   able to read the API's files, for example in one repository.

## Requests

`api.get`, `api.post`, `api.put`, `api.patch` and `api.delete` take the route
path as written in the API, and one options object:

```ts
await api.get('/api/users/:id', { params: { id: '1' } });
await api.get('/api/users', { query: { page: 2, tags: ['a', 'b'] } });
await api.post('/api/users', { body: { name: 'Ada' } });
await api.post('/api/upload', { form: { title: 'Doc', file } });
await api.get('/api/files/*', { wildcardParams: ['docs', 'a.png'] });
```

| Option | Use |
|--------|-----|
| `params` | `[id]` folders. Required when the path has them |
| `wildcardParams` | The parts matched by `[...]`, one item per part |
| `query` | Arrays repeat the key; `undefined` and `null` are left out |
| `body` | Sent as JSON. `FormData`, `Blob` and other raw bodies are sent as is |
| `form` | Sent as multipart form data, for routes with a `form` schema |
| `headers` | Added to the client headers; the same name replaces |
| `signal` | Cancels the request |
| `init` | Other `fetch` options, like `credentials` |

## Responses

An error status does not throw. Check `error`, `ok` or `status`:

```ts
const { data, error } = await api.get('/api/users/:id', { params: { id } });
if (error) {
    console.error(error.title); // Problem Details by default
} else {
    console.log(data.name); // typed from the response schema
}
```

- Add a `response` schema to type `data`. Without one it is `unknown`.
- Each declared status has its own type:
  `response: { 201: User, 409: z.object({ taken: z.string() }) }`, then check
  `result.status === 409`.
- `result.response` is the real `Response`. Files and event streams are left
  unread there.
- A request that gets no response (network down, aborted) throws, like `fetch`.

Name a type for props or variables with
`ApiData<Api, 'GET', '/api/users/:id'>` and
`ApiBody<Api, 'POST', '/api/users'>`.

## Client options

```ts
const api = onetype<Api>('https://api.example.com', {
    headers: () => ({ authorization: `Bearer ${getToken()}` }), // each request
    init: { credentials: 'include' },
});
```

Use `''` as the URL when the API has the same origin. For another origin, add the
`cors` hook to the API.

## Typed tests

```ts
import { createTestApp } from 'burger-api/testing';

const app = createTestApp(burger);
const api = onetype<Api>('http://localhost', { fetch: app.request });
```

## JavaScript APIs

It works with `schema.js` too. Set `allowJs: true` in the frontend's
`tsconfig.json`, or TypeScript reports that it cannot find the types.
