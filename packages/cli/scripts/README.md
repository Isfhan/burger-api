# CLI scripts

Scripts for building, installing and releasing the BurgerAPI CLI executable.

```
scripts/
├── build-executable.ts   # build one executable (used by the build:* scripts)
├── install/
│   ├── install.sh        # Linux, macOS, WSL installer
│   └── install.ps1       # Windows installer
├── uninstall/
│   ├── uninstall.sh      # Linux, macOS, WSL uninstaller
│   └── uninstall.ps1     # Windows uninstaller
└── release/
    └── release-cli.sh    # tag the current CLI version (cli/vX) and push it
```

## Build an executable

From `packages/cli`:

```bash
bun run build:linux       # dist/burger-api-linux      (bun-linux-x64)
bun run build:win         # dist/burger-api.exe        (bun-windows-x64)
bun run build:mac         # dist/burger-api-mac        (bun-darwin-arm64)
bun run build:mac-intel   # dist/burger-api-mac-intel  (bun-darwin-x64)
bun run build:all         # all four
```

The CLI version from `package.json` is built into the executable.

## Install

```bash
# Linux, macOS, WSL
curl -fsSL https://burger-api.com/install.sh | bash
```

```powershell
# Windows PowerShell
irm https://burger-api.com/install.ps1 | iex
```

The installer downloads the latest executable from GitHub Releases, checks it
against `checksums.txt`, removes old versions (a global `@burger-api/cli` from
Bun or npm, and the previous executable), and adds the install folder to your
`PATH` (bash, zsh and fish on Linux and macOS).

## Uninstall

```bash
# Linux, macOS, WSL
curl -fsSL https://burger-api.com/uninstall.sh | bash
```

```powershell
# Windows PowerShell
irm https://burger-api.com/uninstall.ps1 | iex
```

## Website deployment

The install and uninstall scripts are served by the website. When one
changes, copy it to the website's public folder so these URLs stay current:

- `https://burger-api.com/install.sh`
- `https://burger-api.com/install.ps1`
- `https://burger-api.com/uninstall.sh`
- `https://burger-api.com/uninstall.ps1`
