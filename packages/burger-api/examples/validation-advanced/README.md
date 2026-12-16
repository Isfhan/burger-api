# Validation Advanced Example

Coercion, shared schemas and response validation.

## Routes

| Method | Route | What it shows |
| --- | --- | --- |
| `GET` | `/api/items?page=1&limit=10` | Query coercion (`"1"` becomes `1`), a shared `PaginationQuery` schema, a `200` response schema |
| `POST` | `/api/items` | Body validation and a `201` response schema |

## Key ideas

- **Coercion:** `validation: { coerce: true }` in `new Burger({...})` turns
  on coercion for query, params, headers and cookies app-wide. A route can
  opt in with `coerce: true` on one method, or `export const coerce = true` in
  `schema.ts` for every method in the file.
- **Shared schemas:** `src/schemas.ts` exports plain Zod schemas (`Item`,
  `PaginationQuery`) that `schema.ts` files import. Define once, reuse
  anywhere.
- **Response validation:** `response: { '200': ... }` declares a schema per
  status code (or class, like `2xx`). With
  `validation: { responseValidation: 'dev' }` (the default) a mismatch is
  checked in debug mode only; `'enforce'` checks it always.
- **Typed handlers:** `BurgerContext<typeof GET>` types `ctx.validated` from
  the schema.

## Run

```bash
bun link burger-api
bun run src/index.ts
```

## Test

```bash
bun test api.test.ts
```
