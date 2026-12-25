# Changelog: @burger-api/cli

## 1.0.0-beta.14 (December 26, 2026)

- New projects: `AGENTS.md` now tells your coding agent about the typed client,
  streaming and test helpers, so it uses them instead of writing its own.
- The burger-api skill now loads in agents that read its header strictly. Before,
  they could skip it. Run `burger-api skills install --force` to update it.
- The skill starts with a "What do you want to do?" table.

## 1.0.0-beta.13 (December 26, 2026)

- `generate client` writes `src/client.gen.ts`, the API types for
  `burger-api/client`. After that, `dev` keeps the file up to date.
- `create` and `generate route` add a `response` schema to the starter route, so its
  reply is typed in the client and shown in the API docs.

## 1.0.0-beta.12 (December 26, 2026)

- `burger-api start` gives your app up to 30 seconds to stop, so its graceful
  shutdown is not cut short.
- `add` and `doctor` know the new `csrf`, `health-check`, `ip-filter`,
  `server-timing` and `webhook-signature` hooks, the `idempotency` plugin, and
  the new versions of `compression`, `rate-limiter` and `session`.
- `add rate-limiter` and `add session` also copy the optional Redis and SQLite
  stores.

## 1.0.0-beta.11 (December 24, 2026)

- `build --compile` and `build:exec` have two new options. Both need Bun 1.5:
  - `--trim` leaves unused Bun and Node.js APIs out of the executable, so the
    file is much smaller.
  - `--aot` (experimental) compiles your app to machine code. The file is
    smaller still and uses less memory. It type-checks your app first, and
    builds only for the system you are on.
- `build` no longer warns about a bare `await ;` when your entry file uses
  `await app.serve(...)`.
- The standalone CLI files now include Bun 1.5.0, with its security fixes.

## 1.0.0-beta.10 (December 22, 2026)

- `generate route` no longer makes new routes public. The generated
  `config.ts` used to set `auth: false`, so a new route skipped your auth
  plugin. Now it follows your auth, and `auth: false` is a comment you can
  turn on.
- `doctor`, `dev` and `build` now catch a forbidden `middleware`, `use` or
  `webhook` file. Before, `doctor` passed a project that could not start.
- `doctor` shows the installed burger-api version, counts errors and warnings
  separately, uses project-relative paths, and names both folders when two
  dynamic folders clash.
- `build` now says what the bundle holds. An app with pages is still one
  self-contained file, so the message no longer tells you to deploy the
  whole directory. On `--target=node`, the pages warning only shows when you
  have dynamic `[param]` pages, which need Bun.
- `create --help` spells BurgerAPI as one word, and the Vercel WebSocket
  error reads "1 was found".

## 1.0.0-beta.9 (December 17, 2026)

- `create` writes `.mcp.json`, so Claude Code starts the new BurgerAPI MCP
  server (`@burger-api/mcp`) in the project. `AGENTS.md` names it, and
  `.gitignore` ignores `.burger/`.
- `dev` writes `.burger/dev.json` (port and status) and `.burger/dev.log`
  (the last 500 lines of output, without colors). The MCP server reads them.
  The terminal output is unchanged.
- `dev` no longer restarts once right after startup on Windows, and no
  longer restarts on changes inside `node_modules/`, `.burger/`, `.build/`
  or `.git/` when the entry file sits at the project root.
- New `@burger-api/cli/api` entry for other burger-api tools: the data of
  `inspect --json`, `doctor --json` and the dev state files.

## 1.0.0-beta.8 (December 14, 2026)

- The `AGENTS.md` that `create` writes points coding agents to the docs
  bundled with the installed burger-api (`node_modules/burger-api/dist/docs/`).

## 1.0.0-beta.7 (December 12, 2026)

- All CLI messages and the files `create` writes are plain sentences, without
  dashes.

## 1.0.0-beta.6 (November 28, 2026)

- `build:exec` has `--no-minify` to turn minifying off. Its `--minify` flag is
  removed: output was already minified by default, so the flag did nothing.
- A `build` for Bun prints an `https://` address when the app sets the `tls`
  option.
- `doctor` messages are plain sentences, without dashes.

## 1.0.0-beta.5 (November 27, 2026)

- `dev` keeps restarting on `burger.build.ts` changes after an editor saves
  it by writing a new file and renaming it over the old one. Before, on Linux,
  `dev` stopped seeing changes to the file after the first such save.

## 1.0.0-beta.4 (November 27, 2026)

- **`doctor` checks the hooks and plugins in `ecosystem/`.** An auth plugin
  (jwt-auth, api-key, basic-auth, session, oidc) copied before 1.0.0-beta.3
  still checks credentials after validation. `doctor` now reports it as a
  security issue and exits `1`, with the fix:
  `burger-api add <name> --force`. An older copy of any other add-on is a
  warning. Your own hooks and plugins are not checked.
- Every official hook and plugin now ships a `package.json` with its version,
  so `doctor` can tell old copies from new ones. The auth plugins are at
  `0.2.0`.
- `start` warns when `.build/bundle/app.js` is older than any file in `src/`,
  `ecosystem/` or `burger.build.ts`. Before, it only looked at `src/`, so a
  bundle built before `burger-api add --force` ran without a warning.
- `dev` restarts on edits in `ecosystem/` even when the folder was created
  after `dev` started (for example by `burger-api add` in another terminal).

## 1.0.0-beta.3 (November 26, 2026)

- `dev` and `start` pass `SIGTERM` and `SIGHUP` (and `SIGINT`) to the server
  and wait for it to stop, so a stopped CLI no longer leaves the server
  running and holding its port. If the server does not stop within 5
  seconds it is killed; a second signal kills it at once. **Exit codes
  changed:** Ctrl+C now exits `130`, `SIGTERM` `143`, `SIGHUP` `129`.
- `create --no-api` without `--pages` or `--ws` stops with an error before
  writing anything, because the project would serve nothing.
- The standalone executable (install script and GitHub Releases) finds the
  project's own packages, so `doctor` no longer reports `burger-api` as
  missing in a project that has it.
- `build --target=node` checks that `@burger-api/node-server` is installed
  before it removes the old build, so a failed build keeps your last one.
- `start` without a build says it is running from source and suggests
  `burger-api build`.
- **Exit code changed:** `skills install` for a skill that is already
  installed, with no terminal and no `--force`, skips it with a warning and
  exits `0`, the same as `add`.
- `doctor` warns about route files that export lowercase methods (`get`
  instead of `GET`) or an uppercase method that is not a function.
- `add` prints `onRequest` as the place for logger, security-headers and
  compression, so they cover every response.

## 1.0.0-beta.2 (November 23, 2026)

- `build` works when the entry uses `export const app = new Burger({...})`.
- `build` works when the project path contains an apostrophe (for example
  `C:\Users\O'Brien`).
- `build` reads `target` from `burger.build.ts` when `--target` is not given.
- After `build --target=vercel` (or `cloudflare`, `deno`), the project's
  `bun run typecheck` passes: generated entries are excluded from type checks.
- `build` warns when the `new Burger(...)` options are not an inline object
  literal, instead of dropping them silently.
- `build`: a route folder name with characters that can never match a request
  (spaces, non-ASCII) fails the build with a clear message, the same rule as
  the framework.
- `build --target=deno` (and `vercel`) works for projects with pages: page
  HTML is embedded in the build instead of imported as a file.
- `build --target=vercel` refuses to write `api/index.ts` when your API (or
  pages, or websocket) folder is the project-root `api/`, instead of hiding
  your routes from later builds.
- `dev` restarts when files in `ecosystem/` or `burger.build.ts` change.
- Install scripts:
  - On Windows, an error no longer closes your PowerShell window.
  - The old CLI is removed only after the new one is downloaded and
    verified, so a failed download leaves your current CLI working.

## 1.0.0-beta.1 (November 2, 2026)

- `build` on Windows: rebuilding while the app still runs from the old build
  now says to stop the app first, instead of failing with a raw `EBUSY` error.

## 1.0.0-beta (November 2, 2026)

> **A new CLI for the new BurgerAPI.** 1.0.0-beta is a rewrite that goes with
> `burger-api@1.0.0-beta`, not an update to `0.9.9`. It scaffolds,
> builds and checks projects for the new framework.
>
> `npm i -g @burger-api/cli` now installs 1.0.0-beta. The old line stays on npm
> as `@burger-api/cli@0.9.9`. Upgrading an existing app? Follow
> [Migrating from 0.9.x](https://burger-api.com/docs/migration).
>
> This is a beta: please [open an issue](https://github.com/isfhan/burger-api/issues)
> if anything breaks or feels wrong.

### Requirements

- **Bun 1.4.4+** (October 2026 security fixes).
- Published to npm with provenance.

### Highlights

- **`create`** for TypeScript or JavaScript projects, with optional pages,
  WebSocket routes and AI agent skills.
- **`generate`** for routes, hooks, plugins and WebSocket routes.
- **`inspect` and `doctor`** to see and check a project, with `--json` output
  for tools and AI agents.
- **`build --target`** for Bun, Node, Cloudflare Workers, Deno and Vercel.
- **A more reliable `dev`** that picks up new route folders without a restart.

### Breaking changes from 0.9.x

- `burger-api serve` is removed: use `burger-api dev`.
- `burger.config.ts` is no longer read: rename it to `burger.build.ts`.

### What's new

**`create`**

- `--lang ts|js`: JavaScript projects use `jsconfig.json` with type checking
  and JSDoc types.
- `--yes` / `--defaults`, `--pages`, `--ws`, `--no-api`, `--api-dir`,
  `--api-prefix` and `--no-skills`. Without a terminal (CI), `create` never
  prompts.
- Every project gets an `AGENTS.md` with rules for AI agents, and TypeScript
  projects get a `src/types.ts` for app-wide types.
- New projects type-check with `bun check` and use TypeScript 7.
- If setup fails, the half-created folder is removed.

**`generate` (alias `g`)**

- `generate route|hook|plugin|ws <name>` follows the project's language
  (or `--lang`).
- `generate hook` and `generate plugin` tell you when an official package
  already exists, so you can `burger-api add` it instead.

**`add`, `list` and `skills`**

- `add` works for both hooks and plugins and prints the exact code to wire
  them in.
- `--force` replaces an existing install without a prompt.
- The ecosystem list is cached locally for a few hours. If GitHub is
  unreachable, the CLI uses the cached copy and says so.
- Downloads come from the `main` branch (override with `BURGER_API_BRANCH`).
- `skills install` puts skills in both `.agents/skills/` and
  `.claude/skills/`, so every agent finds them.

**`build` and `build:exec`**

- `--target=bun|node|cloudflare|deno|vercel` writes a ready-to-deploy build for
  each platform.
- Portable targets warn about Bun-only code (`Bun.*`, `bun:*`, pub/sub).
- Production builds keep every route file (`hooks`, `schema`, `openapi`,
  `config`) and every app file, for TypeScript and JavaScript.
- Projects with pages build and run with custom prefixes.

**`dev` and `start`**

- `dev` watches the whole app folder and keeps running after a crash.
- `start` names the file it runs and warns when the build is older than
  `src/`.
- Both check `--port` (1–65535).

**`inspect` and `doctor`**

- `inspect` lists every route, hook, plugin and convention file.
- `doctor` checks the project structure, the config files, that every route
  loads, and your Bun and Node versions. It exits with an error code on
  failure.
- `--json` on both gives one versioned result object.

**Install and update**

- The install scripts remove old versions first (a global `@burger-api/cli`
  from Bun or npm, and the previous executable), and warn when another
  `burger-api` still comes first on `PATH`.
- Unexpected errors end with a hint to update to the latest CLI.

**Local mode**

- `--local` (or `BURGER_API_LOCAL=1`) uses your local burger-api checkout
  instead of npm and GitHub. For working on BurgerAPI itself.

---

## Previous versions (0.x)

### 0.9.9 (June 29, 2026)

- Added `skills install`, `skills list` and `skills available`.
- `create` asks whether to add AI agent skills, which replace
  `.llm-context/`.

### 0.9.8 (May 16, 2026)

- The scaffolded `index.html` uses your API prefix and folder names.

### 0.9.7 (May 16, 2026)

- Commands exit cleanly when they finish; Ctrl+C handling for `serve`.

### 0.9.6 (March 18, 2026)

- `create` writes a `burger.config.ts` from your answers.
- One build pipeline for bundles and executables, with routes found at build
  time.
- Production builds keep middleware and OpenAPI options.

### 0.7.0 (December 23, 2025)

- Published to npm as `@burger-api/cli` (`bun add -g @burger-api/cli`).

### 0.6.6 (December 23, 2025)

- Added `.llm-context` AI context files to new projects.

### 0.6.3 (December 17, 2025)

- Added a release workflow for executables.

### 0.1.0 (December 14, 2025)

- First release: `create`, `list`, `add`, `build`, `build:exec` and `serve`,
  on Windows, macOS and Linux.
