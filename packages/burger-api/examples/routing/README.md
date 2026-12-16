# Routing Example

File-based routing with dynamic params (`[id]`), a group folder
(`(group)`), and a static route next to a dynamic one.

## Routes

| File | Route |
| --- | --- |
| `src/api/(group)/products/route.ts` | `GET`, `POST /api/products` |
| `src/api/(group)/products/detail/route.ts` | `GET /api/products/detail` |
| `src/api/(group)/products/[id]/route.ts` | `GET /api/products/:id` |
| `src/api/(group)/profile/[id]/route.ts` | `GET /api/profile/:id` |

A group folder like `(group)` only organizes files: it is not part of the
URL, and its routes share no files. `/api/products/detail` matches the static
`detail` folder before `[id]`.

## Run

```bash
bun link burger-api
bun run src/index.ts
```

## Test

```bash
bun test api.test.ts
```
