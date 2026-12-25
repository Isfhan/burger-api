# Webhook Signature Hook

Verifies incoming webhook requests against a shared secret before the handler
runs. Covers Stripe, GitHub, Slack, Standard Webhooks and custom schemes.

It uses WebCrypto HMAC-SHA-256 with `crypto.subtle.verify`, which compares
signatures in constant time.

## Features

- Stripe `Stripe-Signature` with `t=` and multiple `v1=` signatures
- GitHub `X-Hub-Signature-256` with `sha256=`
- Slack `X-Slack-Signature` and `X-Slack-Request-Timestamp`
- Standard Webhooks `webhook-id`, `webhook-timestamp` and `webhook-signature`
- String secret or array of secrets for rotation
- Timestamp tolerance for providers that sign a timestamp
- Custom `verify(ctx, rawBody)` function for other providers
- Missing, invalid, old or far-future signatures get a generic `401`

## Installation

```bash
burger-api add webhook-signature
```

## Usage

It is a `beforeRoute` hook. It runs after the auth `transform`, after body
validation, before the handler and before route hooks that follow it.

```typescript
// src/hooks.ts
import { webhookSignature } from '../ecosystem/hooks/webhook-signature/webhook-signature';

export const beforeRoute = [
    webhookSignature({
        provider: 'stripe',
        secret: process.env.STRIPE_WEBHOOK_SECRET!,
    }),
];
```

### Secret rotation

Pass an array. A signature matching any secret is accepted.

```typescript
export const beforeRoute = [
    webhookSignature({
        provider: 'github',
        secret: [process.env.WEBHOOK_SECRET!, process.env.WEBHOOK_SECRET_OLD!],
    }),
];
```

### Slack and Standard Webhooks

```typescript
export const beforeRoute = [
    webhookSignature({
        provider: 'slack',
        secret: process.env.SLACK_SIGNING_SECRET!,
        tolerance: 300,
    }),
];

export const standard = webhookSignature({
    provider: 'standard',
    // Standard secrets look like whsec_<base64>.
    secret: process.env.STANDARD_WEBHOOK_SECRET!,
});
```

### Custom provider

```typescript
export const beforeRoute = [
    webhookSignature({
        verify: async (ctx, rawBody) => {
            const signature = ctx.headers.get('X-My-Signature');
            return await checkMySignature(signature, rawBody);
        },
    }),
];
```

The `rawBody` argument is a `Uint8Array` of the exact request bytes. The
custom function runs before the handler; return `true` to continue.

## Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `provider` | `'stripe' \| 'github' \| 'slack' \| 'standard' \| { verify }` | none | Built-in provider or custom verifier object |
| `secret` | `string \| string[]` | none | Signing secret, or array for rotation; required for built-in providers |
| `tolerance` | `number` | `300` | Maximum timestamp difference in seconds |
| `verify` | `(ctx, rawBody) => boolean \| Promise<boolean>` | none | Custom verifier shorthand |

Use either `provider` or `verify`.

## Signature formats

- Stripe signs `t + "." + rawBody` over the exact `t` value in the header. Several `v1=` entries are all tried. Unknown entries such as `secret` or `destination` are ignored. The tolerance applies to `t`.
- GitHub signs `rawBody` and sends `X-Hub-Signature-256: sha256=<hex>`. It sets no timestamp, so `tolerance` is not used for GitHub.
- Slack signs `v0:timestamp:rawBody`. The signature header is `X-Slack-Signature: v0=<hex>` and the timestamp is `X-Slack-Request-Timestamp`. The tolerance applies to that timestamp.
- Standard Webhooks signs `webhook-id + "." + webhook-timestamp + "." + rawBody`. The signature header is a space-delimited list; every `v1,<base64>` entry is tried. A `whsec_` prefix is base64 decoded at startup. The tolerance applies to `webhook-timestamp`.

Signature bytes are checked with `crypto.subtle.verify`, so comparison is
constant time. A missing header, malformed value, wrong secret, wrong body,
stale timestamp and far-future timestamp all produce `HTTPError(401)` with the
same message: `Webhook signature verification failed`.

## Body schemas

Validation runs before `beforeRoute`. A route with a `body` schema validates
the body first, then the signature hook runs. The raw body stays readable
after validation: `ctx.text()`, `ctx.json()` and `ctx.arrayBuffer()` work, and
the signature is computed over the exact request bytes, never a re-serialized
JSON object.

Keep these points in mind:

- A request that fails validation is rejected before signature verification
  runs.
- The schema must accept the payload shape before signature verification can
  succeed.
- Do not parse the body inside another hook before this one and re-encode it.
  Read bytes with `ctx.arrayBuffer()` if you need the body in a custom hook.

## Notes

- An empty secret throws at startup. Generate secrets with enough entropy and
  load them from the environment.
- `tolerance` default `300` accepts timestamps within 300 seconds of now. Old
  and far-future timestamps are rejected.
- Use the secret format from the provider: Stripe, GitHub and Slack secrets
  are used as UTF-8 text; Standard Webhooks `whsec_` secrets are base64.
- The hook verifies authenticity only. Combine it with IP allow lists if the
  provider publishes sending addresses, and keep handlers idempotent for
  retried deliveries.
