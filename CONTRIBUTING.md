# Contributing to BurgerAPI

Thank you for investing your time in contributing to BurgerAPI! Any
contribution you make will be greatly appreciated.

Read our [Code of Conduct](./CODE_OF_CONDUCT.md) to keep our community
approachable and respectable.

## Setup Local Development Environment

BurgerAPI requires [Bun](https://bun.sh) 1.4.4 or later. The
`@burger-api/node-server` tests also need Node 24 or later.

Read [AGENTS.md](./AGENTS.md) first. It describes the public architecture
(file conventions, hooks, plugins, `BurgerContext`) and the project rules.

1.  Clone the repository:

    ```bash
    git clone https://github.com/isfhan/burger-api.git
    cd burger-api
    ```

2.  Install dependencies:

    ```bash
    bun install
    ```

3.  Build the framework (the CLI, the MCP server and the tests use its
    `dist/`):

    ```bash
    bun run build
    ```

4.  Run the basic example app:

    ```bash
    bun run dev
    ```

To try the CLI on a real project from your checkout, see
[LOCAL_TESTING.md](./LOCAL_TESTING.md).

## Testing

All tests use [Bun's test runner](https://bun.sh/docs/cli/test).

```bash
# Every suite + typecheck, with a summary
bun run test:all

# Also the full CLI end-to-end tests (Bun, Node 24, deno, wrangler)
E2E_FULL=1 bun run test:all

# Framework only
bun run test:framework

# CLI only
bun run test:cli

# MCP server only
bun run test:mcp

# Route-sync (ensures dev and production routing match)
bun run test:route-sync

# One framework area, from the package folder
cd packages/burger-api && bun run test:router
```

When changing route or path conversion logic, always run `bun run test:route-sync`
from the repo root and update both the framework and CLI implementations if the
test fails.

## Typecheck

```bash
bun run typecheck
```

## Pull Request Guidelines

- Base your work on the `main` branch.
- Verify the full test suite passes before requesting review.
- Follow the existing code style and conventions.
- Add tests for new features.
- Update documentation as needed.
- Keep PRs focused on a single concern.

### Adding New Features

- Provide a reason why you would like to add this feature. Open an issue first
  to discuss with maintainers.
- Add test cases to cover the core functionality.

### Fixing Bugs

- Include a link to the issue being fixed in the PR description.
- Provide a detailed description of the bug.
- Add appropriate test coverage.

## Code Style

- The project uses [Prettier](https://prettier.io/) (`.prettierrc`): 4 spaces,
  single quotes.
- TypeScript with strict typing. Short, plain comments.
- ESM modules only (`import`/`export`).
- Bun-native APIs (`Bun.serve`, `Bun.write`, `Bun.file`) over Node.js
  alternatives. The core stays portable behind adapters.
- Never mention other frameworks in code or comments.

## Documentation

- Framework: `packages/burger-api/README.md`
- CLI: `packages/cli/README.md`
- Node server: `packages/node-server/README.md`
- MCP server: `packages/mcp/README.md`
- Agent docs shipped in the package: `ecosystem/skills/burger-api/` (copied to
  `dist/docs/` on build; keep it current with every user-visible change)
- Website: [burger-api.com](https://burger-api.com)

## License

By contributing, you agree that your contributions will be licensed under the
[MIT License](./LICENSE).
