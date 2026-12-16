# Publishing @burger-api/cli

The CLI is released by GitHub Actions when a `cli/v*` tag is pushed. Nobody
runs `npm publish` by hand. One tag starts two workflows:

- `.github/workflows/release-cli-npm.yml` publishes `@burger-api/cli` to npm.
- `.github/workflows/release-cli.yml` builds the executables and creates the
  GitHub Release that the install scripts download from.

## Before you release

From the repo root:

```bash
bun install
bun run test:all             # every suite + typecheck
E2E_FULL=1 bun run test:all  # also the full CLI end-to-end tests
```

Then check what npm will receive:

```bash
cd packages/cli
npm pack --dry-run           # src/, README.md, CHANGELOG.md, LICENSE
```

To try an executable locally:

```bash
bun run build:linux          # or build:win, build:mac, build:mac-intel, build:all
./dist/burger-api-linux --version
./dist/burger-api-linux create smoke-test --yes
```

If the release changes `ecosystem/` (hooks, plugins, skills), merge that to
`main` first: `add`, `list` and `skills` read the ecosystem from GitHub.

## Release

1. Open a `chore/release-*` pull request that sets `"version"` in
   `packages/cli/package.json` (for example `1.0.1`) and adds the date to the
   release in `CHANGELOG.md`.
2. Merge it into `main`.
3. Put an annotated tag on the merge commit and push it. The tag must match
   the version exactly:

   ```bash
   git checkout main && git pull
   git tag -a cli/v1.0.1 -m "Release CLI v1.0.1"
   git push origin cli/v1.0.1
   ```

   `./packages/cli/scripts/release/release-cli.sh` does the same: it reads
   the version from `package.json`, refuses a tag that already exists, and
   pushes an annotated tag on the current commit.

`release-cli-npm.yml` then:

1. checks that `package.json` matches the tag,
2. builds the framework and runs the CLI tests and the CLI e2e tests,
3. runs `npm pack --dry-run` to list the files,
4. publishes with `npm publish --access public --provenance --tag latest`.

`release-cli.yml` then:

1. builds `burger-api-linux`, `burger-api.exe`, `burger-api-mac` (ARM64) and
   `burger-api-mac-intel`,
2. writes `checksums.txt` (SHA256),
3. checks that the Linux executable prints the tag version,
4. creates the GitHub Release with the four executables and `checksums.txt`.

If a run fails after the tag is pushed, fix the problem and start the workflow
again from the Actions tab (**Run workflow**, with the same version). There is
no need to delete the tag.

## Order with the other packages

New projects install `burger-api` and `@burger-api/node-server` from npm, so
publish those first:

1. `burger-api/v*`
2. `node-server/v*`
3. `cli/v*`
4. `mcp/v*` (depends on the CLI version it needs)

## Versions

Follow [semver](https://semver.org): a patch for fixes, a minor for new
features, a major for breaking changes. Every release publishes under the
`latest` dist-tag.

## After the release

```bash
npm view @burger-api/cli dist-tags   # latest should be the new version
bunx @burger-api/cli@latest --version
```

Then check the
[latest GitHub Release](https://github.com/isfhan/burger-api/releases/latest)
has the four executables and `checksums.txt`, and run the install script once:

```bash
curl -fsSL https://burger-api.com/install.sh | bash
burger-api --version
```

## Setup (one time)

- Repository secret `NPM_TOKEN`: an npm automation token with publish access
  to the `@burger-api` scope.
- `release-cli-npm.yml` needs `id-token: write` for provenance, and
  `release-cli.yml` needs `contents: write` to create the release (both
  already set).
