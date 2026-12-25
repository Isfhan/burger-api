# IP Filter Hook

Allows or denies requests by IPv4 or IPv6 address or CIDR range.
Rejected requests get `403 Forbidden`.

## Features

- IPv4 and IPv6 addresses, single addresses or CIDR ranges
- IPv4-mapped IPv6 normalized (`::ffff:1.2.3.4` equals `1.2.3.4`)
- `::` IPv6 compression and full IPv6 forms match the same address
- Deny rules win over allow rules
- Fails closed when the client IP is unknown
- Rules are validated and parsed once at startup
- Custom `getIp` for trusted proxy setups

## Installation

```bash
burger-api add ip-filter
```

## Usage

Wire it into `onRequest` so rejected requests never reach a route.

```typescript
// src/hooks.ts
import { ipFilter } from '../ecosystem/hooks/ip-filter/ip-filter';

export const onRequest = [
    ipFilter({ allow: ['10.0.0.0/8', '2001:db8::/32'] }),
];
```

### Deny a range

```typescript
export const onRequest = [
    ipFilter({
        deny: ['203.0.113.0/24', '2001:db8:bad::/48'],
    }),
];
```

### Deny wins over allow

```typescript
export const onRequest = [
    ipFilter({
        allow: ['10.0.0.0/8'],
        deny: ['10.0.0.5', '10.0.1.0/24'],
    }),
];
```

### Client IP behind a proxy

By default the hook uses `ctx.ip`, the socket peer address. It never reads
`X-Forwarded-For`, `X-Real-IP` or other forwarded headers. Behind a proxy,
`ctx.ip` is the proxy's address for every client. Provide `getIp` only when
your proxy overwrites the forwarded header on every request:

```typescript
export const onRequest = [
    ipFilter({
        allow: ['203.0.113.0/24'],
        getIp: (ctx) => {
            const forwarded = ctx.headers.get('X-Forwarded-For');
            return forwarded?.split(',')[0]?.trim() ?? ctx.ip;
        },
    }),
];
```

Do not trust `X-Forwarded-For` from clients directly. Without a proxy that
overwrites it, clients can spoof the header to bypass the filter.

## Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `allow` | `string \| string[]` | none | Allowed addresses or CIDR ranges |
| `deny` | `string \| string[]` | none | Denied addresses or CIDR ranges |
| `getIp` | `(ctx) => string \| null \| undefined` | `ctx.ip` | Returns the client IP |

## Behavior

- Each rule is a single IPv4/IPv6 address or an address followed by `/` and a
  prefix length (`10.0.0.0/8`, `2001:db8::/32`).
- Invalid rules throw at startup with a message naming the rule and how to
  fix it. Rules are parsed once when `ipFilter()` is called.
- `::ffff:1.2.3.4` is treated as `1.2.3.4`, including IPv4 CIDR rules over
  mapped addresses. IPv4 and IPv6 rules match their own address family.
- Deny rules are checked before allow rules. A denied address is rejected even
  if it is also allowed.
- When `allow` is set, an address that does not match an allow rule is
  rejected with `403`, and an unknown client IP is rejected too (fail closed).
- When only `deny` is set, an unknown client IP is also rejected with `403`,
  because the hook cannot prove the address is not denied. Documented here so
  `ctx.ip`-less runtimes fail closed instead of silently skipping the filter.
- When neither `allow` nor `deny` is set, all requests pass.
- Rejections throw an `HTTPError` with status `403`, so the normal `onError`
  path and error response apply.
