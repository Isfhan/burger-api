# Compression Hook

Compresses responses with zstd, Brotli, gzip or deflate, choosing the first
encoding the client accepts and the runtime supports.

## Features

- `zstd`, `br`, `gzip` and `deflate` through `CompressionStream`
- Detects supported formats at startup and offers only those
- Honours `Accept-Encoding` q-values, `q=0`, `*` and `identity`
- Minimum-size threshold
- Content-type include and exclude filters
- Skips already compressed and bodiless responses
- Skips event streams, `no-transform` responses, and `206` partial content
- Only uses the compressed body when it is smaller
- Sets `Content-Encoding` and appends `Vary: Accept-Encoding`

## Installation

```bash
burger-api add compression
```

## Usage

The hook returns a response transform, so wire it into `onRequest`. `onRequest`
runs for every request, so compression also covers 404, 405, validation and
`onError` responses, and sees the final status.

```typescript
// src/hooks.ts
import { compress } from '../ecosystem/hooks/compression/compression';

export const onRequest = [compress()];
```

### Custom threshold

```typescript
export const onRequest = [
    compress({ threshold: 2048 }), // only responses larger than 2KB
];
```

### Restrict content types

```typescript
export const onRequest = [
    compress({
        contentTypes: /^(text\/|application\/(json|javascript|xml))/,
    }),
];
```

### Choose server preference

```typescript
export const onRequest = [
    compress({ encodings: ['br', 'gzip', 'deflate'] }),
];
```

## Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `threshold` | `number` | `1024` | Minimum body size in bytes to compress |
| `encodings` | `('br' \| 'zstd' \| 'gzip' \| 'deflate')[]` | `['zstd', 'br', 'gzip', 'deflate']` | Encodings to offer, in the server's order of preference |
| `contentTypes` | `string[] \| RegExp` | - | Only compress matching content types |
| `excludeContentTypes` | `string[] \| RegExp` | `['image/', 'video/', 'audio/', 'font/']` | Skip matching content types |

## How it works

1. At startup the hook probes `CompressionStream` with each format. Formats the
   runtime rejects are left out, so a Cloudflare Worker offers gzip and deflate
   while Bun offers all four.
2. Reads `Accept-Encoding` and picks the acceptable encoding with the highest
   quality. Equal qualities use the order in `encodings`. `q=0` disables a
   coding even when `*` matches it; `*` supplies the quality for unlisted
   codings; an explicit `identity` takes part in the comparison.
3. Skips responses that already have `Content-Encoding`, have no body, or are
   `204`/`304`/`206`.
4. Skips `text/event-stream` (live streams must pass through unbuffered) and
   responses with `Cache-Control: no-transform`.
5. Skips excluded content types, and non-matching types when `contentTypes`
   is set.
6. Compresses the body and uses the result only if it is smaller than the
   original.
7. On compression, sets `Content-Encoding`, appends `Accept-Encoding` to
   `Vary` (keeping tokens other hooks set), and removes `Content-Length`.

## Default order

The default is `['zstd', 'br', 'gzip', 'deflate']`. Dynamic responses are
usually small and latency-sensitive: zstd compresses much faster than Brotli
at a similar ratio, so it comes first. Brotli follows for clients that do not
send zstd, then gzip and deflate as universal fallbacks. Use the `encodings`
option to prefer Brotli for static content.

## Runtime formats

`br` means the HTTP `Content-Encoding: br` (Brotli). The hook maps it to the
runtime `CompressionStream` name the runtime accepts (`br` or `brotli`) and
maps `zstd` to `zstd`. `Content-Encoding` always carries the HTTP name, never
`brotli`.

## Notes

- Compression runs on the whole body, so very large streaming responses are
  buffered before they are sent.
- `Content-Encoding` names and decompression round trips are covered for every
  format the runtime supports.
- If a CDN in front of your app already compresses, disable this hook to
  avoid double compression.
