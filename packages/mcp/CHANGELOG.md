# Changelog: @burger-api/mcp

## 0.1.1 (December 26, 2026)

- The server tells your agent how to call the API from a frontend with full types.

## 0.1.0 (December 17, 2026)

First release: the MCP server for BurgerAPI projects, over stdio.

- Tools: `project_info`, `list_routes`, `run_doctor`, `get_dev_logs`,
  `get_openapi` and `call_route`.
- `call_route` only calls the local dev server on `127.0.0.1`.
- Serves MCP 2026-07-28 and the 2025 protocol versions.
