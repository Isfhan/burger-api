# Error Handling Example

Shows how validation errors and bad requests become clear error responses. A
failed schema check throws `ValidationError`, which the framework turns into
a `422` RFC 9457 Problem Details response.

## Routes

| Method | Route | Validation |
| --- | --- | --- |
| `POST` | `/api/products` | body: `name` (string, min 1), `price` (positive number) |
| `GET` | `/api/products/detail` | none (a static route next to `[id]`) |
| `GET` | `/api/products/:id` | params: `id` (number, min 1); query: optional `search` |

Unknown paths return `404`, and a wrong method returns `405` with an `Allow`
header.

## Files

```
src/
├── index.ts               # creates the app (debug: true) and starts the server
├── hooks.ts               # global beforeRoute logger
└── api/
    └── products/
        ├── route.ts       # POST /api/products
        ├── schema.ts      # body schema
        ├── openapi.ts     # OpenAPI metadata
        ├── hooks.ts       # beforeRoute hook for this route only
        ├── detail/
        │   └── route.ts   # GET /api/products/detail
        └── [id]/
            ├── route.ts   # GET /api/products/:id
            ├── schema.ts  # params and query schemas
            ├── openapi.ts
            └── hooks.ts
```

## Run

```bash
bun link burger-api
bun run src/index.ts
```

Then try it:

```bash
# Valid
curl -X POST http://localhost:4000/api/products \
  -H "Content-Type: application/json" \
  -d '{"name": "Test Product", "price": 99.99}'

# 422: missing name
curl -X POST http://localhost:4000/api/products \
  -H "Content-Type: application/json" \
  -d '{"price": 99.99}'

# 200, then 422
curl http://localhost:4000/api/products/1
curl http://localhost:4000/api/products/invalid
```

## Test

The tests start their own server:

```bash
bun test api.test.ts
```

They cover valid and invalid bodies, invalid ids (non-numeric, zero,
negative), the static `detail` route, `404`, `405` and malformed JSON.
