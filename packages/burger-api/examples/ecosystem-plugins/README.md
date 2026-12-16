# Ecosystem Plugins Example

An official plugin from `ecosystem/plugins/`, registered in `src/plugins.ts`
with `burger.usePlugin()`.

## Plugins

| Plugin | Purpose |
| --- | --- |
| `api-key` | API key authentication from a request header |

`GET /api` needs a valid key in the `X-API-Key` header (`demo-api-key-123`). In your own project,
`burger-api add api-key` copies the plugin into `ecosystem/plugins/`.

## Run

```bash
bun link burger-api
bun run src/index.ts
```

## Test

```bash
bun test api.test.ts
```
