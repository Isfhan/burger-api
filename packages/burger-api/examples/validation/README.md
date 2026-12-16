# Validation Example

Validate the query, the JSON body and route params with Zod schemas in
`schema.ts`. A failed check returns `422` with an RFC 9457 Problem Details
body, and the handler never runs.

## Routes

| Method | Route | Validation |
| --- | --- | --- |
| `GET` | `/api/products?search=...` | query: `search` (required string) |
| `POST` | `/api/products` | body: `name` (string, min 1), `price` (positive number) |
| `GET` | `/api/products/:id` | params: `id` (string, min 1) |

`src/api/products/route.ts` uses `defineRoute(schema, handler)`, so
`ctx.validated.query` and `ctx.validated.body` are typed from `schema.ts`.

## More schema slots

A method schema can also have `headers`, `cookies`, `form` (multipart or
urlencoded, instead of `body`) and `response`. Any Standard Schema library
works (Zod, Valibot, ArkType). See `validation-advanced` for coercion, shared
schemas and response validation.

## Files

```
src/
├── index.ts
├── hooks.ts               # global beforeRoute logger
└── api/
    └── products/
        ├── route.ts       # GET, POST /api/products
        ├── schema.ts      # query and body schemas
        ├── hooks.ts       # beforeRoute hook for this route only
        └── [id]/
            ├── route.ts   # GET /api/products/:id
            ├── schema.ts  # params schema
            └── hooks.ts
```

## Run

```bash
bun link burger-api
bun run src/index.ts
```

Then try it:

```bash
curl "http://localhost:4000/api/products?search=test"   # 200
curl "http://localhost:4000/api/products"               # 422: search is required

curl -X POST http://localhost:4000/api/products \
  -H "Content-Type: application/json" \
  -d '{"name": "Test Product", "price": 99.99}'         # 200

curl -X POST http://localhost:4000/api/products \
  -H "Content-Type: application/json" \
  -d '{"price": 99.99}'                                 # 422: name is required
```

## Test

The tests start their own server:

```bash
bun test api.test.ts
```
