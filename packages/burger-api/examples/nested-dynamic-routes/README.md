# Nested Dynamic Routes Example

Routes with more than one dynamic segment, with params checked by Zod
schemas.

## Routes

| Method | Route | Validation |
| --- | --- | --- |
| `GET` | `/api/users` | none |
| `GET` | `/api/users/:userId` | `userId` (string, min 1) |
| `GET` | `/api/users/:userId/posts/:postId` | `userId` and `postId` (string, min 1) |

Each `[name]` folder becomes a `:name` segment. The values are in
`ctx.params`, and after validation in `ctx.validated.params`. A static
segment always wins over a dynamic one at the same level, so `/api/users`
never reaches `[userId]`.

## Files

```
src/
├── index.ts
└── api/
    └── users/
        ├── route.ts               # GET /api/users
        └── [userId]/
            ├── route.ts           # GET /api/users/:userId
            ├── schema.ts          # params schema
            └── posts/
                └── [postId]/
                    ├── route.ts   # GET /api/users/:userId/posts/:postId
                    └── schema.ts
```

## Run

```bash
bun link burger-api
bun run src/index.ts
```

Then try it:

```bash
curl http://localhost:4000/api/users
curl http://localhost:4000/api/users/1
curl http://localhost:4000/api/users/1/posts/100
```

## Test

The tests start their own server:

```bash
bun test api.test.ts
```
