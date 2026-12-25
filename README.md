<div align="center">

<img src="https://github.com/user-attachments/assets/0d9b376e-1d89-479a-aa7f-e7ee3c6b2342" alt="BurgerAPI" width="420" />

### AI-native. Bun-fast. Type-safe.

A file-based API framework for Bun, built for you and your coding agent.

[![CI][ci-badge]][ci] [![npm][npm-badge]][npm] [![downloads][dl-badge]][npm] [![Bun][bun-badge]][bun] [![license][license-badge]](./LICENSE)

[**Docs**](https://burger-api.com/docs) &nbsp;•&nbsp;
[Quick start](#quick-start) &nbsp;•&nbsp;
[Built for coding agents](#built-for-coding-agents) &nbsp;•&nbsp;
[Examples](./packages/burger-api/examples) &nbsp;•&nbsp;
[Discussions](https://github.com/Isfhan/burger-api/discussions)

</div>

> [!NOTE]
> **1.0.0-beta is a new BurgerAPI**, rebuilt from the ground up. Coming from
> `burger-api@0.9.7`? Read the [migration guide](https://burger-api.com/docs/migration).
> What is new: the [beta release post](https://burger-api.com/blog/burger-api-v1.0.0-beta-release).

## Quick start

```bash
bunx @burger-api/cli create my-api
cd my-api
bun run dev
```

Open http://localhost:4000/docs for your live API docs.

## Folders are routes

```text
src/api/
└── users/
    └── [id]/
        ├── route.ts    GET /api/users/:id
        └── schema.ts   validates params and query
```

```ts
// src/api/users/[id]/schema.ts
import { z } from 'zod';

export const GET = {
    params: z.object({ id: z.uuid() }),
    query: z.object({ fields: z.string().optional() }),
};
```

```ts
// src/api/users/[id]/route.ts
import { defineRoute } from 'burger-api';
import { GET as GetSchema } from './schema';

export const GET = defineRoute(GetSchema, (ctx) => {
    const { id } = ctx.validated.params; // typed from schema.ts
    return Response.json({ id });
});
```

A bad request gets a `422` with a clear error, the route shows up in the
OpenAPI spec, and your editor knows every type.

## Features

- **[File-based routing](https://burger-api.com/docs/routing/file-based-routing):**
  folders become URLs, with `[param]` and `[...]` wildcard routes.
- **[Validation](https://burger-api.com/docs/validation/zod):** Zod, Valibot
  or ArkType for body, form, query, params, headers, cookies and responses,
  with a typed `ctx.validated`.
- **[Hooks](https://burger-api.com/docs/hooks/system):** six lifecycle points
  (`onRequest`, `transform`, `beforeRoute`, `afterRoute`, `mapResponse`,
  `onError`), global or per route.
- **[Plugins and providers](https://burger-api.com/docs/core-concepts/providers):**
  add features in `src/plugins.ts`, share services in `src/providers.ts`, and
  clean providers up on shutdown with `onStop`.
- **[OpenAPI 3.1](https://burger-api.com/docs/api/openapi):** generated from
  your routes, with Swagger UI, Scalar or Redoc at `/docs`.
- **[WebSockets](https://burger-api.com/docs/websocket/overview) and pages:**
  file-based, next to your API.
- **Production safety:** graceful shutdown on SIGTERM/SIGINT drains running
  requests, closes WebSockets, runs provider cleanup, and exits cleanly.
  `burger.stop()` does the same without exiting the process.
- **TypeShake, the typed client:** call your API from the frontend with
  `burger-api/client`. Paths, params, body and response are typed from your schemas.
- **Server-Sent Events and testing:** `burger-api/sse` streams SSE with
  heartbeats and cleanup, and `burger-api/testing` sends in-process test
  requests with no port.
- **[Runs everywhere](https://burger-api.com/docs/compatibility):** Bun, Node,
  Cloudflare Workers, Deno and Vercel.
- **Fast by design:** routes and hooks are prepared once at startup, so each
  request does only the work it needs.

## Built for coding agents

Every project is ready for your coding agent from the first command.

| | What your agent gets |
| --- | --- |
| **`AGENTS.md`** | `create` writes the project rules agents read first: commands, layout and conventions. |
| **Agent skill** | How routes, validation, hooks and plugins work, for Claude Code, Codex, OpenCode and other agents. |
| **[MCP server](https://burger-api.com/docs/ai-assistance/mcp)** | `@burger-api/mcp` lets the agent list routes, read dev server logs, run doctor checks and call your local routes. `create` writes `.mcp.json`. |
| **[Docs MCP](https://burger-api.com/docs/ai-assistance/mcp#docs-mcp-server)** | Search these docs from any agent at `https://burger-api.com/mcp`. |
| **Docs in the package** | `node_modules/burger-api/dist/docs/` matches the version you installed. |
| **Markdown docs** | Every page at burger-api.com as Markdown, plus [`llms.txt`](https://burger-api.com/llms.txt). |
| **Clear feedback** | Startup errors that say how to fix the problem, and `burger-api doctor --json`. |

Add the docs MCP to Claude Code:

```bash
claude mcp add --transport http burger-api-docs https://burger-api.com/mcp
```

More in [Working with Coding Agents](https://burger-api.com/docs/ai-assistance/ai-native).

## Packages

| Package | Description |
| --- | --- |
| [`burger-api`](./packages/burger-api) | The framework |
| [`@burger-api/cli`](./packages/cli) | Create, run, build and check projects |
| [`@burger-api/mcp`](./packages/mcp) | MCP server for coding agents |
| [`@burger-api/node-server`](./packages/node-server) | Run a burger-api app on Node.js |
| [`ecosystem/`](./ecosystem) | Official hooks and plugins, added with `burger-api add` |

## Documentation

Guides, API reference, deployment and tutorials are on
**[burger-api.com](https://burger-api.com/docs)**.

## Contributing

Bug reports, ideas and pull requests are welcome. Questions go to
[Discussions](https://github.com/Isfhan/burger-api/discussions).

<details>
<summary>Set up the repo</summary>

```bash
git clone https://github.com/Isfhan/burger-api.git
cd burger-api
bun install
bun run build
bun run test:all
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) for the details.

</details>

<a href="https://github.com/Isfhan/burger-api/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=Isfhan/burger-api" alt="Contributors" />
</a>

## License

[MIT](./LICENSE) © [Isfhan Ahmed](https://github.com/isfhan)

[ci-badge]: https://img.shields.io/github/actions/workflow/status/Isfhan/burger-api/ci.yml?branch=main&label=CI&labelColor=1f2937
[ci]: https://github.com/Isfhan/burger-api/actions/workflows/ci.yml
[npm-badge]: https://img.shields.io/npm/v/burger-api?label=npm&color=f97316&labelColor=1f2937
[npm]: https://www.npmjs.com/package/burger-api
[dl-badge]: https://img.shields.io/npm/dm/burger-api?color=f97316&labelColor=1f2937
[bun-badge]: https://img.shields.io/badge/Bun-1.4.4%2B-f97316?logo=bun&logoColor=white&labelColor=1f2937
[bun]: https://bun.sh
[license-badge]: https://img.shields.io/badge/license-MIT-f97316?labelColor=1f2937
