# Root-level Tests (`test/`)

This folder holds **workspace-level** tests at the repository root (not
inside `packages/burger-api/test/`). They cover behavior that spans packages
or the public contract, not framework-internal units.

## What lives here

| File | Purpose |
| --- | --- |
| `router.test.ts` | Router dispatch: static, `:param` and `*` routes, precedence, auto-HEAD, loose trailing slash, 404 and 405 with `Allow`, hook delegation, `AllowCache`, compile-time duplicate and ambiguity guards. |
| `route-sync.test.ts` | CLI and framework **path-conversion parity**: the CLI's route paths and the framework's runtime paths must agree (for example `[id]` to `:id`, `[...]` to `*`). |

## How to run

Run **everything** from the repository root:

```bash
bun run test:all      # every suite (framework, ecosystem, CLI, node-server, MCP) + typecheck, with a summary
```

Run just this folder:

```bash
bun run test:route-sync
bun test test/router.test.ts
```

When you change route or path conversion logic, run `bun run test:route-sync`
and update both the framework and the CLI if it fails.

## Relationship to package tests

Framework-internal tests (`BurgerContext`, `parseQuery`, `applySet`,
`RouteAccessAnalyzer`, router context threading) live under
`packages/burger-api/test/context/` and run in `test:all` as the `context`
suite. Keep new framework-internal tests in the package; keep cross-package
and public-contract tests here.
