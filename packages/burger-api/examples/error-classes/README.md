# Error Classes Example

Throw HTTP error classes from a handler and let the framework build the
response.

## Routes

| Route | Throws |
| --- | --- |
| `GET /api/users/:id` | `NotFoundError` (404) for an unknown id |
| `GET /api/admin` | `UnauthorizedError` (401) with no `Authorization` header, `ForbiddenError` (403) for a wrong token (`Bearer admin-token` passes) |
| `GET /api/users` | Nothing: lists the users |

Every error becomes an RFC 9457 Problem Details response. `src/hooks.ts` adds
a global `onError` hook that logs each error.

## Run

```bash
bun link burger-api
bun run src/index.ts
```

## Test

```bash
bun test api.test.ts
```
