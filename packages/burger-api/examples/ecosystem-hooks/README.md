# Ecosystem Hooks Example

All 9 official hooks from `ecosystem/hooks/`, wired as global hooks in
`src/hooks.ts`.

## Hooks

| Hook | Purpose | Hook point |
| --- | --- | --- |
| `cors` | Cross-Origin Resource Sharing headers and preflight | `onRequest` |
| `logger` | Request and response logging | `beforeRoute` |
| `rate-limiter` | Rate limiting per client | `beforeRoute` |
| `compression` | Response body compression | `beforeRoute` |
| `security-headers` | Security-related headers | `beforeRoute` |
| `timeout` | Request timeout | `beforeRoute` |
| `body-size-limiter` | Request body size limit | `beforeRoute` |
| `cache` | Cache-Control headers (`noCache()`) | `beforeRoute` |
| `health-check` | Live and ready endpoints (`/livez`, `/readyz`) | `onRequest` |

`cors` runs in `onRequest` (before routing) so it can answer `OPTIONS`
preflight requests. Auth lives in `ecosystem/plugins/` (see
`ecosystem-plugins`). In your own project, `burger-api add <name>` copies a
hook into `ecosystem/hooks/`.

## Run

```bash
bun link burger-api
bun run src/index.ts
```

## Test

```bash
bun test api.test.ts
```
