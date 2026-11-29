# Validation Reference

## Schema Location

Validation schemas live in `schema.ts` next to `route.ts` (or `schema.js` /
`schema.mjs`). Each HTTP method gets a named uppercase export, consistent with
`route.ts` and `openapi.ts`:

```typescript
// api/users/schema.ts
import { z } from 'zod';

export const GET = {
    query: z.object({ page: z.coerce.number().min(1).max(100) }),
};

export const POST = {
    body: z.object({
        name: z.string().min(1, 'Name is required'),
        email: z.string().email('Invalid email'),
    }),
    response: {
        '201': z.object({ id: z.number(), name: z.string(), email: z.string() }),
    },
};
```

Schemas are optional. A route without a `schema.ts` skips validation entirely.
When a method declares a `body` schema, a non-JSON body is rejected with
`415 Unsupported Media Type` (`application/*+json` counts as JSON).

## Supported Targets

| Target | Source | When |
|---|---|---|
| `params` | URL path segments (`[id]`) | Always |
| `query` | URL query string | Any request with a query |
| `body` | JSON request body | When the method has a body |
| `form` | Form body (`multipart/form-data` or urlencoded), files included | When the method has a body |
| `headers` | Request headers | Always |
| `cookies` | Cookie values | Always |
| `response` | Handler response (per status code) | Optional, mode-gated |

## Forms and File Uploads

Use `form` instead of `body` to accept a `multipart/form-data` or
`application/x-www-form-urlencoded` body. Only routes with a `form` schema
accept forms; `body` routes stay JSON-only. A method has `body` or `form`,
not both (startup error).

```typescript
// api/avatars/schema.ts
export const POST = {
    form: z.object({
        name: z.string(),
        avatar: z.file().max(2_000_000).mime(['image/png', 'image/jpeg']),
        tags: z.array(z.string()).optional(), // a repeated field is an array
    }),
};

// api/avatars/route.ts
export const POST = defineRoute(PostSchema, async (ctx) => {
    const { name, avatar } = ctx.validated.form; // avatar is a File
    await Bun.write(`uploads/${avatar.name}`, avatar);
    return Response.json({ name, size: avatar.size }, { status: 201 });
});
```

Form values are text: use `export const coerce = true` or `z.coerce.*` for
numbers and booleans. JSON sent to a `form` route gets `415`. `ctx.formData()`
still works in the handler after validation. OpenAPI lists the request as
`multipart/form-data`, with file fields marked as binary.

## Accessing Validated Data

Validated data is available on `ctx.validated`, typed from the route's
`schema.ts` when the handler is wrapped in `defineRoute(GetSchema, …)` (the
scaffolded pattern). Declared slots are always populated after validation:

```typescript
// route.ts
import { defineRoute } from 'burger-api';
import { GET as GetSchema, POST as PostSchema } from './schema';

export const POST = defineRoute(PostSchema, (ctx) => {
    const body = ctx.validated.body;  // { name: string, email: string }
    return Response.json(body, { status: 201 });
});

export const GET = defineRoute(GetSchema, (ctx) => {
    // ctx.validated.params is the typed params channel (schema-typed path
    // parameters); raw ctx.params stays a runtime string record.
    const page = ctx.validated.query.page;
    return Response.json({ page });
});
```

Typing the parameter as `BurgerContext<typeof GetSchema>` works the same way
without `defineRoute`. Invalid slots (e.g. `ctx.validated.unknown`) fail at
compile time; slots without a schema are `unknown`.

## Sharing Schemas Across Routes

Define a shape once in its own file and import it into route schemas. Plain
TypeScript, fully typed, no registry:

```typescript
// src/schemas.ts
import { z } from 'zod';

export const Pagination = z.object({
    page: z.number().min(1).default(1),
    limit: z.number().min(1).max(100).default(20),
});
```

```typescript
// api/items/schema.ts
import { Pagination } from '../../schemas';

export const GET = { query: Pagination };
```

## Automatic Type Conversion (Coercion)

Enable app-wide coercion so string query/params become numbers and booleans
without repeating `z.coerce.*`:

```typescript
// src/index.ts
const burger = new Burger({
    apiDir: './src/api',
    validation: { coerce: true },
});
```

Or per route method:

```typescript
// api/items/schema.ts
export const GET = {
    coerce: true,
    query: z.object({ n: z.number(), b: z.boolean() }),
};
// ?n=42&b=true  =>  { n: 42, b: true }
```

Or for every method in one `schema.ts`, with a top-level export:

```typescript
// api/items/schema.ts
export const coerce = true;
export const GET = { query: z.object({ n: z.number() }) };
```

## Response Validation

Declare what a handler returns and BurgerAPI checks it. Modes: `off` (skip),
`dev` (log a warning, default), `enforce` (replace the response with an
error). Configurable globally (`validation.responseValidation`) and per route
(`config.ts`). Only JSON responses are checked.

```typescript
// api/users/schema.ts
export const GET = {
    response: { 200: z.object({ ok: z.boolean() }) },
};
```

## Standard Schema Support

Any Standard Schema library (Zod v4, Valibot, ArkType, Effect Schema) works
through the same `schema.ts` exports. Zod is the default. Sync validation only.

## Error Handling

Validation failures throw `ValidationError` → 422 Unprocessable Entity:

```json
{
    "type": "about:blank",
    "title": "Validation Error",
    "status": 422,
    "detail": "body: Name is required",
    "errors": {
        "body": [{ "path": ["name"], "message": "Name is required" }]
    }
}
```

Errors follow the RFC 9457 Problem Details format. Control the shape with
`validation.errorFormat` (`plain` or `problem+json`, default `problem+json`);
production bodies never leak stacks or schema internals. Catch and customize in
an `onError` hook.

## Common Zod Patterns

```typescript
// Automatic type conversion (also called coercion): turn strings into numbers, e.g. "42" → 42 (for query params)
z.coerce.number().min(1)

// Optional fields
z.string().optional()

// Default values
z.coerce.number().default(10)

// String validation
z.string().email()
z.string().min(3).max(100)
z.string().regex(/^[a-z]+$/)

// Number validation
z.number().positive().int()
z.number().min(0).max(100)

// Arrays
z.array(z.string())
z.array(z.object({ id: z.string() }))

// Union types
z.union([z.literal('active'), z.literal('inactive')])
```
