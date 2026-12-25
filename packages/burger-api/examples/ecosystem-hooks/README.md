# Ecosystem Hooks Example

All 13 official hooks from `ecosystem/hooks/`, wired as global hooks in
`src/hooks.ts`.

## Hooks

| Hook | Purpose | Hook point |
| --- | --- | --- |
| `cors` | Cross-Origin Resource Sharing headers and preflight | `onRequest` |
| `csrf` | CSRF protection for state-changing requests | `onRequest` |
| `server-timing` | `Server-Timing` response header with named spans | `onRequest` |
| `webhook-signature` | Webhook signature verification (demo verifier accepts all) | `beforeRoute` |
| `idempotency` | Saved response replay for `Idempotency-Key` requests | `beforeRoute` |
| `logger` | Request and response logging | `beforeRoute` |
| `rate-limiter` | Rate limiting per client | `beforeRoute` |
| `ip-filter` | IPv4/IPv6 allow and deny rules | `beforeRoute` |
| `compression` | Response body compression | `beforeRoute` |
| `security-headers` | Security-related headers | `beforeRoute` |
| `timeout` | Request timeout | `beforeRoute` |
| `body-size-limiter` | Request body size limit | `beforeRoute` |
| `cache` | Cache-Control headers (`noCache()`) | `beforeRoute` |

`cors`, `csrf` and `server-timing` run in `onRequest` (before routing) so they
cover every request. Auth lives in `ecosystem/plugins/` (see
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
