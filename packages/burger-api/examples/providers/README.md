# Providers Example

Share services with `burger.provide()` and read them from `ctx.services`.

## Files

- `src/providers.ts`: found by the framework at startup. Its default export
  gets a registrar and calls `burger.provide('db', ...)` and
  `burger.provide('logger', ...)`.
- `src/index.ts`: creates the app and starts the server. No `provide()` calls
  here.
- `src/api/users/route.ts`: `GET /api/users` reads `ctx.services.db` and
  `ctx.services.logger`.
- `src/api/users/[id]/route.ts`: `GET /api/users/:id`, throws `NotFoundError`
  for an unknown id.

To type `ctx.services`, augment `BurgerServices` with
`declare module 'burger-api'` (usually in `src/types.ts`).

## Run

```bash
bun link burger-api
bun run src/index.ts
```

## Test

```bash
bun test api.test.ts
```
