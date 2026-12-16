# CLI Tests Guide

Tests for the BurgerAPI CLI (`packages/cli`), run with Bun's test runner on
Windows, macOS and Linux.

## Quick commands

From the repo root, run the default CLI suite:

```bash
bun run test:cli
```

From `packages/cli`:

```bash
bun run test          # default suite: test/**, minus test/e2e and test/e2e-full
bun run test:e2e      # e2e tests: test/e2e/** (slow, needs network)
bun run test:e2e:full # full CLI e2e: test/e2e-full/** (slow, see below)
bun run typecheck     # tsc --noEmit
```

Run one file or a directory:

```bash
bun test test/scanner.test.ts
bun test ./test/e2e
```

## Test files

File names start with the area they cover:

| Files | What they cover |
| --- | --- |
| `create*.test.ts` | Name checks, flags, prompts, generated files (`AGENTS.md`, config, landing page, `--no-api`) |
| `add*.test.ts` | `add` helpers, the install flow and the overwrite prompt (mocked GitHub) |
| `list-*.test.ts`, `skills-*.test.ts` | Catalog listing, skill install into both skill folders, stale-cache fallback |
| `generate*.test.ts` | Route, hook, plugin and ws templates, and the ecosystem hint |
| `dev-*.test.ts` | Hot reload, crash recovery, env, ecosystem watching, `.burger/dev.json` and `dev.log` |
| `start*.test.ts` | Entry resolution, port checks, stale-bundle warning |
| `build-*.test.ts` | Targets, generated entry, kept options, WebSocket routes, `build:exec` options, standalone bundles |
| `doctor*.test.ts`, `inspect*.test.ts` | Checks, handler exports, `--json` output |
| `scanner*.test.ts`, `route-methods.test.ts`, `virtual-entry*.test.ts`, `entry-options.test.ts` | Route discovery and the production build entry |
| `github-helpers.test.ts`, `ecosystem-cache.test.ts`, `cache-key-scoping.test.ts`, `local-mode.test.ts` | GitHub downloads, the cache, and `--local` mode |
| `cli-process-exit.test.ts`, `signal-shutdown.test.ts`, `no-dash-messages.test.ts` | Clean exits, signals, and CLI message style |

Helpers that are not tests: `test-utils.ts`, `github-mocks.ts`,
`clack-mock.ts`, `e2e/helpers.ts`, `e2e-full/helpers.ts`,
`e2e-full/blog-fixtures.ts`. Fixture projects live in `fixtures/`.

`test/e2e/`:

- `scaffold-e2e.test.ts`: scaffold, dev, build, start for TS and JS projects,
  plus new-route watching.
- `build-exec.test.ts`: a compiled executable boots on its own.
- `build-target.test.ts`: `--target=cloudflare` and `vercel` output, and
  target checks.
- `create-e2e.test.ts`: the real `create` command, and rollback when install
  fails.
- `real-console.test.ts`: Windows only. `create` in a real console window
  must wait at the first prompt, not crash.

## E2E tests (slow, need network)

`test/e2e/**` scaffolds a project, points `burger-api` at the local package
as a `file:` dependency, and runs `bun install`, which downloads dependencies
from npm. They need network (or a warm Bun cache) and take several minutes.

`bun run test` skips them. Run them with `bun run test:e2e`. The root
`test:all` runs both CLI suites (`cli` and `cli-e2e`).

## Full CLI end-to-end suite (`test:e2e:full`)

`test/e2e-full/**` uses the CLI like a real user. It creates projects with
the real CLI in local mode (`BURGER_API_LOCAL=1`), linked through a separate
`$BUN_INSTALL` sandbox so your global `bun link` store is never touched. It
needs no network beyond the Bun cache. Every project lives in a temp folder
that is removed at the end.

- `blog-ts.test.ts` (`--ws`): JWT login, a posts provider, zod validation,
  per-method `config.ts` auth, CORS, logger and request-id hooks, and a
  WebSocket route that gets a `ctx.publish` broadcast. Checks doctor,
  inspect, typecheck, dev with a hot edit, build + start, a standalone
  bundle, `build:exec`, and the cloudflare Bun-only warning.
- `site-js.test.ts` (`--lang js --pages`): pages plus API, with the same
  checks (no `build:exec`).
- `api-prefix.test.ts` (`--api-prefix /v1`): `/v1` routing, plus
  `--target=node` under Node 24+, `--target=deno` under `deno serve`, and
  `--target=cloudflare` under `wrangler dev`.
- `standalone-doctor.test.ts`: the compiled CLI finds the project's packages
  (`doctor` on a correct project passes).
- `zz-summary.test.ts`: runs last and prints the check table
  (PASS / SKIP / FAIL).

Each project also runs a shared smoke set over real HTTP: health 200, unknown
path 404, validation 422, auth (401, login, then 201), CORS header,
`/openapi.json`, `/docs`, and (blog-ts) a WebSocket broadcast.

You need Bun. Node 24+, deno and wrangler are optional: a missing runtime
records a SKIP with the reason instead of a failure.

```bash
bun run test:e2e:full          # from packages/cli
E2E_FULL=1 bun run test:all    # from the root: adds the cli-e2e-full suite
```

## Optional environment variables

- `BUILD_BUNDLE_PATH`: custom path to the bundle run by
  `build-output.test.ts`. The example is built there when the file is
  missing.
- `BURGER_API_CLI_LIST_EXIT_TEST=1`: runs the GitHub-backed `burger-api ls`
  exit test (skipped by default).
- `BURGER_API_CLI_SKILLS_EXIT_TEST=1`: runs the GitHub-backed
  `burger-api skills available` exit test (skipped by default).

## The bundle for `build-output.test.ts`

`build-output.test.ts` never skips. When the bundle is missing, it copies the
production-app example to a temp folder, links the local `burger-api`
package (no `bun install`, no network), builds it, and copies the bundle to
the expected path. To build it by hand (needs the framework `dist`):

```bash
cd packages/burger-api/examples/production-app
bun run ../../../cli/src/index.ts build src/index.ts --outfile .build/bundle/app.js
cd ../../../cli
bun test test/build-output.test.ts
```

## Prompt tests and module mocks

Bun does not isolate `mock.module()` per test file, and `mock.restore()` does
not undo a module mock. So the prompt tests live in their own files, install
the mock before importing the command under test (`clack-mock.ts`), and
register the real module again in `afterAll` so later files see it
untouched.
