# Wildcard Routes Example

A `[...]` folder matches any number of path segments. The matched segments
are in `ctx.wildcardParams` (an array). Named wildcards like `[...slug]` are
a startup error.

## Routes

| File | Route | Example URL |
| --- | --- | --- |
| `admin/route.ts` | `/api/admin` | `/api/admin` |
| `admin/[...]/route.ts` | `/api/admin/*` | `/api/admin/users/42` |
| `auth/[...]/route.ts` | `/api/auth/*` | `/api/auth` and `/api/auth/login` |
| `users/route.ts` | `/api/users` | `/api/users` |
| `users/[userId]/route.ts` | `/api/users/:userId` | `/api/users/1` |
| `users/[userId]/[...]/route.ts` | `/api/users/:userId/*` | `/api/users/1/settings/privacy` |
| `users/[userId]/posts/[postId]/route.ts` | `/api/users/:userId/posts/:postId` | `/api/users/1/posts/100` |

All files are under `src/api/`. The `[userId]` routes validate `userId` with
a `schema.ts`.

## Which route wins

At each level, a static segment beats a `:param`, and a `:param` beats a
wildcard:

- `/api/admin` goes to `admin/route.ts`, not the wildcard next to it.
- `/api/auth` has no static route, so the `auth/[...]` wildcard takes it.
- `/api/users/1/posts/100` goes to the `posts/[postId]` route, not
  `[userId]/[...]`.
- `/api/users/1/profile` has no exact route, so `[userId]/[...]` takes it.

## Run

```bash
bun link burger-api
bun run src/index.ts
```

Then try it:

```bash
curl http://localhost:4000/api/admin
curl http://localhost:4000/api/admin/users
curl http://localhost:4000/api/auth/login
curl http://localhost:4000/api/users/1/profile
curl http://localhost:4000/api/users/1/posts/100
```

## Test

The tests start their own server:

```bash
bun test api.test.ts
```

See the [wildcard routes guide](https://burger-api.com/docs/routing/api/wildcard-routes)
for more.
