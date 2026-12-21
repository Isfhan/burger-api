/**
 * Regression: a non-`--compile` bun build is advertised as a
 * "one self-contained file": the copy must run with no node_modules
 * next to it. The virtual entry statically imports the Bun adapter for
 * bun-target builds (the runtime's computed dynamic import cannot be
 * embedded by Bun.build).
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { copyFileSync, mkdirSync, symlinkSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import {
    getAvailablePort,
    killTree,
    makeTempDir,
    removeDir,
    runCli,
    treeKillSpawnOptions,
    waitForServer,
} from './test-utils';

const BURGER_API_PKG = resolve(import.meta.dir, '..', '..', 'burger-api');

const dirs: string[] = [];
function tempDir(prefix: string): string {
    const dir = makeTempDir(prefix);
    dirs.push(dir);
    return dir;
}

afterEach(() => {
    while (dirs.length > 0) removeDir(dirs.pop()!);
});

describe('bun bundle is self-contained', () => {
    it(
        'runs the copied bundle from an empty dir and serves the route',
        async () => {
            const project = tempDir('burger-selfcontained-');
            mkdirSync(join(project, 'node_modules'), { recursive: true });
            symlinkSync(
                BURGER_API_PKG,
                join(project, 'node_modules', 'burger-api'),
                process.platform === 'win32' ? 'junction' : 'dir'
            );
            writeFileSync(
                join(project, 'package.json'),
                JSON.stringify({
                    name: 'self-contained-test',
                    version: '0.0.0',
                })
            );
            mkdirSync(join(project, 'src', 'api', 'hello'), {
                recursive: true,
            });
            writeFileSync(
                join(project, 'src', 'index.ts'),
                [
                    "import { Burger } from 'burger-api';",
                    'const app = new Burger({',
                    "    apiDir: './src/api',",
                    "    apiPrefix: '/api',",
                    '});',
                    'app.serve(Number(process.env.PORT) || 4000);',
                ].join('\n')
            );
            writeFileSync(
                join(project, 'src', 'api', 'hello', 'route.ts'),
                'export const GET = () => Response.json({ ok: true });\n'
            );

            const build = await runCli(['build', 'src/index.ts'], {
                cwd: project,
            });
            expect(build.exitCode).toBe(0);
            expect(build.stdout).toContain('one self-contained file');

            // Only the bundle is copied — no node_modules, no package.json.
            const standalone = tempDir('burger-standalone-');
            copyFileSync(
                join(project, '.build', 'bundle', 'app.js'),
                join(standalone, 'app.js')
            );

            const port = await getAvailablePort();
            const proc = Bun.spawn(['bun', 'app.js'], {
                cwd: standalone,
                env: { ...process.env, PORT: String(port) },
                stdout: 'pipe',
                stderr: 'pipe',
                ...treeKillSpawnOptions(),
            });
            const stderrReader = new Response(proc.stderr).text();
            try {
                const res = await waitForServer(
                    `http://127.0.0.1:${port}/api/hello`,
                    15_000
                );
                expect(res.status).toBe(200);
                expect(await res.json()).toEqual({ ok: true });
            } finally {
                await killTree(proc);
            }
            const stderr = await stderrReader;
            expect(stderr).not.toContain('Cannot find module');
        },
        30000
    );

    it(
        'an app with pages is one file too: the copy serves pages and assets',
        async () => {
            const project = tempDir('burger-selfcontained-pages-');
            mkdirSync(join(project, 'node_modules'), { recursive: true });
            symlinkSync(
                BURGER_API_PKG,
                join(project, 'node_modules', 'burger-api'),
                process.platform === 'win32' ? 'junction' : 'dir'
            );
            writeFileSync(
                join(project, 'package.json'),
                JSON.stringify({ name: 'self-contained-pages', version: '0.0.0' })
            );
            mkdirSync(join(project, 'src', 'pages', 'assets'), {
                recursive: true,
            });
            writeFileSync(
                join(project, 'src', 'index.ts'),
                [
                    "import { Burger } from 'burger-api';",
                    "const app = new Burger({ pageDir: './src/pages' });",
                    'app.serve(Number(process.env.PORT) || 4000);',
                ].join('\n')
            );
            writeFileSync(
                join(project, 'src', 'pages', 'index.html'),
                '<html><head><link rel="stylesheet" href="/assets/style.css"></head><body>home</body></html>\n'
            );
            writeFileSync(
                join(project, 'src', 'pages', 'assets', 'style.css'),
                'body { color: red; }\n'
            );

            const build = await runCli(['build', 'src/index.ts'], {
                cwd: project,
            });
            expect(build.exitCode).toBe(0);
            expect(build.stdout).toContain('one self-contained file');
            expect(build.stdout).not.toContain('whole directory');

            const standalone = tempDir('burger-standalone-pages-');
            copyFileSync(
                join(project, '.build', 'bundle', 'app.js'),
                join(standalone, 'app.js')
            );

            const port = await getAvailablePort();
            const proc = Bun.spawn(['bun', 'app.js'], {
                cwd: standalone,
                env: { ...process.env, PORT: String(port) },
                stdout: 'pipe',
                stderr: 'pipe',
                ...treeKillSpawnOptions(),
            });
            try {
                const page = await waitForServer(
                    `http://127.0.0.1:${port}/`,
                    15_000
                );
                expect(page.status).toBe(200);
                expect(await page.text()).toContain('home');
                const css = await fetch(
                    `http://127.0.0.1:${port}/assets/style.css`
                );
                expect(css.status).toBe(200);
            } finally {
                await killTree(proc);
            }
        },
        30000
    );

    it(
        'node build warns about dynamic pages only',
        async () => {
            const project = tempDir('burger-node-pages-');
            const linkType = process.platform === 'win32' ? 'junction' : 'dir';
            mkdirSync(join(project, 'node_modules'), { recursive: true });
            symlinkSync(BURGER_API_PKG, join(project, 'node_modules', 'burger-api'), linkType);
            // The build only imports `serve`; a stub avoids needing a built
            // node-server package (its dist/ is not in the repo).
            const stub = join(project, 'node_modules', '@burger-api', 'node-server');
            mkdirSync(stub, { recursive: true });
            writeFileSync(
                join(stub, 'package.json'),
                JSON.stringify({
                    name: '@burger-api/node-server',
                    version: '0.0.0',
                    type: 'module',
                    main: 'index.js',
                })
            );
            writeFileSync(join(stub, 'index.js'), 'export function serve() {}\n');
            writeFileSync(
                join(project, 'package.json'),
                JSON.stringify({
                    name: 'node-pages',
                    version: '0.0.0',
                    dependencies: { '@burger-api/node-server': '*' },
                })
            );
            mkdirSync(join(project, 'src', 'pages'), { recursive: true });
            writeFileSync(
                join(project, 'src', 'index.ts'),
                [
                    "import { Burger } from 'burger-api';",
                    "const app = new Burger({ pageDir: './src/pages' });",
                    'export default app;',
                ].join('\n')
            );
            writeFileSync(join(project, 'src', 'pages', 'index.html'), '<p>home</p>\n');

            const staticOnly = await runCli(['build', 'src/index.ts', '--target=node'], {
                cwd: project,
            });
            expect(staticOnly.exitCode).toBe(0);
            expect(staticOnly.stdout).toContain('one self-contained file');
            expect(staticOnly.stdout).not.toContain('Dynamic [param] pages');

            mkdirSync(join(project, 'src', 'pages', 'blog', '[slug]'), {
                recursive: true,
            });
            writeFileSync(
                join(project, 'src', 'pages', 'blog', '[slug]', 'index.html'),
                '<p>post</p>\n'
            );
            const dynamic = await runCli(['build', 'src/index.ts', '--target=node'], {
                cwd: project,
            });
            expect(dynamic.exitCode).toBe(0);
            expect(dynamic.stdout + dynamic.stderr).toContain('Dynamic [param] pages need Bun');
        },
        60000
    );
});
