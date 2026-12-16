# Page Routing Example

File-based page routing with `.html` and `.tsx` pages under `src/pages/`
(`pageDir`).

## Pages

| File | URL | Type |
| --- | --- | --- |
| `src/pages/index.html` | `/` | Static HTML |
| `src/pages/about.html` | `/about` | Static HTML |
| `src/pages/(marketing)/landing.html` | `/landing` | Static HTML (the group folder is not in the URL) |
| `src/pages/blog/[slug]/index.tsx` | `/blog/:slug` | Dynamic page: a handler that returns a `Response` |
| `src/pages/docs/guides/getting-started.html` | `/docs/guides/getting-started` | Nested static HTML |

## Run

```bash
bun link burger-api
bun run src/index.ts
```

## Test

```bash
bun test api.test.ts
```
