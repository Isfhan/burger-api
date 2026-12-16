# Build Config Example

Shows `burger.build.ts`, the build-time settings file the CLI reads for
production builds. It is not runtime config: the running app never loads it.

## Files

- `burger.build.ts`: at the project root. Tells the CLI where routes live
  (`apiDir`), the URL prefix (`apiPrefix`) and other build settings.
- `src/index.ts`: creates the app and starts the server
- `src/api/health/route.ts` and `openapi.ts`: `GET /api/health`

## Run

```bash
bun link burger-api
bun run src/index.ts
```

## Build

```bash
burger-api build
burger-api start
```

## Test

```bash
bun test api.test.ts
```
