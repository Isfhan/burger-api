# CLI Command Reference

## Installation

```bash
# Global install via Bun
bun add -g @burger-api/cli

# Or use via bunx (no install needed)
bunx @burger-api/cli create my-project

# Or standalone executable
curl -fsSL https://burger-api.com/install.sh | bash
```

## Commands

### `create <project-name>`

Scaffold a new BurgerAPI project with interactive prompts:

```bash
burger-api create my-api
```

Prompts for: API routes (y/n, default yes), API directory name, API prefix, debug mode, Page routes (y/n, default no), Page directory name, Page prefix, WebSocket routes (y/n, default no), WebSocket directory name, AI agent skills (y/n, default yes).

Every project gets `AGENTS.md` (commands, layout, and framework rules for AI
agents, read by Claude Code and other agents) and `.mcp.json`, even with
`--no-skills`. `.mcp.json` registers the `burger-api` MCP server
(`bunx @burger-api/mcp`), which lets an agent list routes, run doctor, read
dev logs and call the local dev server. When skills
are opted in, they are installed to both `.agents/skills/burger-api/` and
`.claude/skills/burger-api/`. TypeScript projects also get `src/types.ts`, a
commented module-augmentation example for app-wide type extensions.

Flags (feature flags imply `--yes`; without a TTY `create` never prompts and uses the defaults plus any flags):

| Flag | Effect |
|------|--------|
| `-l, --lang <ts\|js>` | Project language (default `ts`) |
| `-y, --yes` | Accept all defaults, non-interactive (alias `--defaults`) |
| `--pages` | Include page routes (`src/pages`) |
| `--ws` | Include file-based WebSocket routes (`src/websocket`) |
| `--no-api` | Skip API routes |
| `--api-dir <dir>` | API directory under `src/` (default `api`) |
| `--api-prefix <prefix>` | URL prefix for API routes (default `/api`) |
| `--no-skills` | Skip AI agent skills |
| `--local` | Use the local checkout (bun link) instead of npm/GitHub |

`--local` is also available on `add`, `list`, `skills install`,
`skills available`, `generate hook`, and `generate plugin`.
Set `BURGER_API_LOCAL=1` to turn local mode on for the whole shell.

### `add <names...>`

Download hooks and plugins from the ecosystem into the project:

```bash
burger-api add cors logger rate-limiter
```

Downloads to `ecosystem/hooks/<name>/` (or `ecosystem/plugins/<name>/`). Every
top-level file in the package folder is copied, including optional store files
such as `redis-store.ts` and `sqlite-store.ts` for `rate-limiter` and
`session`; import those separately only when you need them. Shows import
instructions after success: the printed snippet uses the package's real
exported factory name (resolved from the downloaded file, e.g. `jwtAuth()`,
`rateLimit()`), not a guess from the package name, so it's always
pasteable as-is.

Flags: `--force` replaces an existing install without a prompt (also with no
TTY); without it the non-TTY skip message points at `--force`. `--local` reads
the local checkout instead of GitHub.

### `skills install [name]`

Download AI agent skills into the project:

```bash
burger-api skills install
burger-api skills install burger-api
```

Downloads once to `.agents/skills/<name>/`, then copies the folder to
`.claude/skills/<name>/`. Claude Code reads `.claude/skills/`; agents that
support the Agent Skills standard (OpenCode, Codex, and others) read
`.agents/skills/`.

Flags: `--force` replaces an existing install without a prompt (also with no
TTY). `--local` copies the skill from the local checkout instead of GitHub.

### `skills list`

List locally installed skills:

```bash
burger-api skills list
```

Reads `.agents/skills/<name>/SKILL.md` and `.claude/skills/<name>/SKILL.md`
frontmatter. A skill installed in both folders is listed once, with both
locations.

### `skills available`

List all skills available on GitHub:

```bash
burger-api skills available
```

Fetches from the ecosystem repository and shows descriptions parsed from each
skill's `SKILL.md`. Install one with `burger-api skills install <name>`.
`--local` lists the skills in the local checkout instead.

### `list`

List available hooks and plugins from the ecosystem (alias: `ls`):

```bash
burger-api list
burger-api list --local
```

### `dev`

Start a development server with hot reload:

```bash
burger-api dev
burger-api dev --port 4000
burger-api dev --file src/index.ts
```

Default port: `$PORT` or 4000. Default entry: `src/index.ts` (or `.js`/`.mjs`).
`dev` sets `NODE_ENV=development` when unset, which turns debug output on.
It also writes `.burger/dev.json` (where the server runs) and
`.burger/dev.log` (server output). The MCP server reads both.

### `build [file]`

Bundle the project for production (route discovery prepared ahead of time, AOT):

```bash
burger-api build
burger-api build src/index.ts --minify --outfile dist/app.js
burger-api build --target cloudflare
```

Default entry: `src/index.ts` (or `.js`/`.mjs`).

| Flag | Effect |
|------|--------|
| `--target <platform>` | `bun` (default), `node`, `cloudflare`, `deno`, `vercel`; `browser` bundles client code as-is |
| `--outfile <path>` | Output path |
| `--minify` | Minify the output (bun and node targets only) |
| `--sourcemap <type>` | `inline`, `linked` or `none` (bun and node targets only) |
| `--compile` | Build a standalone executable instead (bun target only) |
| `--no-bytecode` | Turn off bytecode (with `--compile`) |
| `--trim` | Leave unused Bun and Node.js APIs out, for a smaller file (with `--compile`, Bun 1.5+) |
| `--aot` | Experimental: compile to machine code; type errors fail the build, current platform only (with `--compile`, Bun 1.5+) |
| `--no-bun-check` | Skip the Bun-only API scan for portable targets |

Default output: `.build/bundle/app.js` (bun, node), `.build/cloudflare/index.ts`,
`.build/deno/index.ts`, `api/index.ts` (vercel), and
`.build/executable/<project>` with `--compile`. The target can also be set in
`burger.build.ts`.

Building for a portable target (`cloudflare`, `deno`, `vercel`, `node`)
prints one warning listing any user source files that import `bun`/`bun:*`,
use the `Bun.` global, or call `ctx.publish()` / `ws.publish()` (Bun pub/sub):
those runtimes have no Bun globals. The build continues; remove the Bun-only
code before deploying.

### `start`

Run the production server without hot reload (sets `NODE_ENV=production`):

```bash
burger-api start
burger-api start --port 8080
burger-api start --file dist/index.js
```

Entry resolution priority: `--file` flag → `.build/bundle/app.js` (if it
exists) → `src/index.ts` (or `.js`/`.mjs`). With no build, `start` runs from
source; run `burger-api build` first to use AOT routes.

### `generate route <path>`

Scaffold a route directory with convention files:

```bash
burger-api generate route users
burger-api generate route "products/[id]"
burger-api generate route users --no-schema --no-openapi
```

Flags: `-l, --lang <ts|js>`, `--no-schema`, `--no-openapi`, `--no-hooks`, `--no-config` (each convention file is included by default; opt out per-file).

### `generate ws <path>`

Scaffold a WebSocket handler directory (`ws.ts` + `hooks.ts` + `config.ts` by default) under `wsDir`:

```bash
burger-api generate ws chat
burger-api generate ws "notifications/[room]"
```

Flags: `-l, --lang <ts|js>`, `--no-hooks`, `--no-config`.

### `generate hook <name>`

Scaffold a hook factory under `ecosystem/hooks/<name>/`:

```bash
burger-api generate hook my-hook
```

### `generate plugin <name>`

Scaffold a plugin under `ecosystem/plugins/<name>/`:

```bash
burger-api generate plugin my-plugin
```

### `generate client`

Write `src/client.gen.ts`, the API types for `burger-api/client`:

```bash
burger-api generate client
```

Once the file exists, `burger-api dev` keeps it up to date. See `client.md`.

### `inspect`

Print a summary of everything discovered in the project: config, API/page/WebSocket routes, hooks, plugins, and convention-file coverage:

```bash
burger-api inspect
burger-api inspect --json
```

`--json` prints a structured result for tools and agents.

Useful to sanity-check a project after scaffolding: a route missing from the printed list usually means a naming or `apiDir` mismatch, not a routing bug.

### `doctor`

Validate project structure and report issues (missing `src/index.ts`, no discoverable routes, a leftover legacy `burger.config.ts`, etc.):

```bash
burger-api doctor
burger-api doctor --json
```

Exits `0` when every check passes and `1` otherwise, so it is safe alongside `bun run typecheck` in CI. `--json` prints the checks as JSON for tools and agents.

### `build:exec [file]`

Compile to a standalone executable (no Bun required on target):

```bash
burger-api build:exec
burger-api build:exec src/index.ts --target bun-linux-x64
burger-api build:exec --no-minify
```

Flags: `--outfile <path>`, `--target <platform>` (`bun-windows-x64`,
`bun-linux-x64`, `bun-darwin-arm64`), `--no-minify` (output is minified by
default), `--no-bytecode`, `--trim` and `--aot` (Bun 1.5+, see `build` above).

Default output: `.build/executable/<project>` (or `.exe` on Windows)

## Production Build Flow

1. CLI scans the apiDir and pageDir when the app is built
2. CLI generates a temporary entry file with static imports
3. Bun bundles the app with embedded route metadata
4. The running server uses embedded routes directly (no filesystem scanning)
