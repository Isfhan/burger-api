# Context Example

Shows the main `BurgerContext` properties in action.

## Routes

| Route | Shows |
| --- | --- |
| `GET /api/cookies` | `ctx.cookies`: parsed request cookies |
| `GET /api/headers` | `ctx.headers`: request headers |
| `GET /api/set` | `ctx.set`: response status and headers |
| `GET /api/config` | `ctx.config`: route config from `config.ts` |
| `POST /api/body` | `ctx.json()`, `ctx.method`, `ctx.url` |

`src/types.ts` augments `RouteConfig` with `declare module 'burger-api'`, so
the keys in `config.ts` are typed on `ctx.config`.

## Run

```bash
bun link burger-api
bun run src/index.ts
```

## Test

```bash
bun test api.test.ts
```
