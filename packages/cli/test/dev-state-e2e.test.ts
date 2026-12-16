/**
 * `burger-api dev` shares its state with local tools: `.burger/dev.json`
 * (port, status) and `.burger/dev.log` (recent output). The terminal still
 * shows the app output, and writing those files never triggers a restart.
 */
import { afterAll, describe, expect, it } from 'bun:test';
import { mkdirSync, symlinkSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { readDevLog, readDevState } from '../src/utils/dev-state';
import {
    getAvailablePort,
    killTree,
    makeTempDir,
    removeDir,
    treeKillSpawnOptions,
    waitForServer,
} from './test-utils';

const BURGER_API_PKG = resolve(import.meta.dir, '..', '..', 'burger-api');
const CLI_ENTRY = resolve(import.meta.dir, '..', 'src', 'index.ts');
const TIMEOUT = 60_000;

const dirs: string[] = [];
afterAll(() => dirs.forEach(removeDir));

/** Temp project; `entryAtRoot` puts index.ts next to package.json. */
function makeProject(entryAtRoot: boolean): { dir: string; entry: string } {
    const dir = makeTempDir('burger-dev-state-e2e-');
    dirs.push(dir);
    mkdirSync(join(dir, 'node_modules'), { recursive: true });
    symlinkSync(
        BURGER_API_PKG,
        join(dir, 'node_modules', 'burger-api'),
        process.platform === 'win32' ? 'junction' : 'dir'
    );
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '0.0.0' }));
    const appDir = entryAtRoot ? dir : join(dir, 'src');
    mkdirSync(join(appDir, 'api', 'hello'), { recursive: true });
    writeFileSync(
        join(appDir, 'index.ts'),
        [
            "import { Burger } from 'burger-api';",
            "const app = new Burger({ apiDir: './api', apiPrefix: '/api' });",
            "console.log('custom startup line');",
            'app.serve(Number(process.env.PORT) || 4000);',
        ].join('\n')
    );
    writeFileSync(
        join(appDir, 'api', 'hello', 'route.ts'),
        "export const GET = () => Response.json({ ok: true });\n"
    );
    return { dir, entry: entryAtRoot ? 'index.ts' : 'src/index.ts' };
}

async function runDev(dir: string, entry: string, check: (port: number) => Promise<void>) {
    const port = await getAvailablePort();
    const proc = Bun.spawn(['bun', CLI_ENTRY, 'dev', '--port', String(port), '--file', entry], {
        cwd: dir,
        stdout: 'pipe',
        stderr: 'pipe',
        ...treeKillSpawnOptions(),
    });
    const out = new Response(proc.stdout).text();
    const err = new Response(proc.stderr).text();
    try {
        await waitForServer(`http://127.0.0.1:${port}/api/hello`, 30_000);
        await check(port);
    } finally {
        await killTree(proc);
    }
    return (await out) + (await err);
}

describe('dev state files', () => {
    it(
        'writes the port and recent output, and still prints to the terminal',
        async () => {
            const { dir, entry } = makeProject(false);
            const terminal = await runDev(dir, entry, async (port) => {
                const state = readDevState(dir);
                expect(state?.port).toBe(port);
                expect(state?.status).toBe('running');
                expect(state?.entry).toBe(entry);
                await Bun.sleep(400);
                expect(readDevLog(dir).join('\n')).toContain('custom startup line');
            });
            expect(terminal).toContain('custom startup line');
            // Reading the route folders at startup is not a change.
            expect(terminal).not.toContain('Restarting');
        },
        TIMEOUT
    );

    it(
        'does not restart itself when the entry is at the project root',
        async () => {
            const { dir, entry } = makeProject(true);
            const terminal = await runDev(dir, entry, async () => {
                await Bun.sleep(2_000);
            });
            expect(terminal).not.toContain('Restarting');
        },
        TIMEOUT
    );
});
