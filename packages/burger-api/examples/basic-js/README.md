# Basic Example (JavaScript)

Minimal BurgerAPI app with a single JavaScript route. It shows the
`--lang js` conventions: `.js` files, ESM imports, and JSDoc types for
`BurgerContext` instead of TypeScript.

## Files

- `src/index.js`: creates the app and starts the server
- `src/api/ping/route.js`: `GET /api/ping`

## Run

```bash
bun link burger-api
bun run src/index.js
```

## Test

```bash
bun test api.test.ts
```
