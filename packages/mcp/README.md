# @burger-api/mcp

The MCP server for [BurgerAPI](https://burger-api.com) projects. It lets your
coding agent see your project the way the framework sees it, and try your
routes on the running dev server.

It runs on your machine, over stdio, in your project folder. It never calls
any host other than your local dev server.

## Setup

Projects made with `burger-api create` already have this in `.mcp.json`:

```json
{
    "mcpServers": {
        "burger-api": {
            "type": "stdio",
            "command": "bunx",
            "args": ["@burger-api/mcp"]
        }
    }
}
```

For an existing project, add that file to the project root, or run:

```bash
claude mcp add burger-api --scope project -- bunx @burger-api/mcp
```

Other agents use the same command (`bunx @burger-api/mcp`) in their own MCP
config file. See [MCP Server](https://burger-api.com/docs/ai-assistance/mcp)
in the docs.

Then start the dev server as usual:

```bash
burger-api dev
```

## Tools

| Tool           | What it does                                                    | Needs `dev` |
| -------------- | --------------------------------------------------------------- | ----------- |
| `project_info` | Name, versions, entry file, docs path, dev server status        | no          |
| `list_routes`  | API, page and WebSocket routes, with methods and convention files | no        |
| `run_doctor`   | The `burger-api doctor` checks                                  | no          |
| `get_dev_logs` | The last lines of `burger-api dev` output                       | yes         |
| `get_openapi`  | The OpenAPI 3.1 document of the running app                     | yes         |
| `call_route`   | One HTTP request to the dev server on `127.0.0.1`               | yes         |

`burger-api dev` writes `.burger/dev.json` (port and status) and
`.burger/dev.log` (recent output). The server reads those files. The folder
ignores itself in git.

## Requirements

- Bun 1.4.4 or newer
- A BurgerAPI project, with `@burger-api/cli` 1.0.0-beta.9 or newer for the
  dev server tools

## Protocol

Built on the official MCP TypeScript SDK. It serves MCP 2026-07-28 and the
2025 protocol versions, so new and older clients both work.

## License

[MIT](https://github.com/isfhan/burger-api/blob/main/LICENSE)
