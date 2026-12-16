/**
 * End to end: the official MCP client talks to `burger-api-mcp` over stdio
 * in a temp project, in both protocol eras (2026-07-28 and 2025).
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { killTree, treeKillSpawnOptions } from '../../cli/test/test-utils';
import { createServer } from 'net';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

const MCP_ENTRY = resolve(import.meta.dir, '..', 'src', 'index.ts');
const CLI_ENTRY = resolve(import.meta.dir, '..', '..', 'cli', 'src', 'index.ts');
const BURGER_API_PKG = resolve(import.meta.dir, '..', '..', 'burger-api');

const TOOLS = [
    'call_route',
    'get_dev_logs',
    'get_openapi',
    'list_routes',
    'project_info',
    'run_doctor',
];

let dir: string;

beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'burger-mcp-'));
    mkdirSync(join(dir, 'node_modules'));
    symlinkSync(
        BURGER_API_PKG,
        join(dir, 'node_modules', 'burger-api'),
        process.platform === 'win32' ? 'junction' : 'dir'
    );
    writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({ name: 'mcp-test', version: '0.0.0', dependencies: { 'burger-api': '*' } })
    );
    mkdirSync(join(dir, 'src', 'api', 'hello'), { recursive: true });
    writeFileSync(
        join(dir, 'src', 'index.ts'),
        [
            "import { Burger } from 'burger-api';",
            "const app = new Burger({ apiDir: './src/api', apiPrefix: '/api' });",
            "console.log('custom startup line');",
            'app.serve(Number(process.env.PORT) || 4000);',
        ].join('\n')
    );
    writeFileSync(
        join(dir, 'src', 'api', 'hello', 'route.ts'),
        [
            'export async function GET(ctx: any) {',
            "    return Response.json({ hello: ctx.query.name ?? 'world' });",
            '}',
            'export async function POST(ctx: any) {',
            '    return Response.json({ got: await ctx.request.json() }, { status: 201 });',
            '}',
        ].join('\n')
    );
});

afterAll(() => {
    for (let i = 0; i < 10; i++) {
        try {
            rmSync(dir, { recursive: true, force: true });
            return;
        } catch {
            Bun.sleepSync(200);
        }
    }
});

async function connect(mode: 'legacy' | { pin: string }): Promise<Client> {
    const client = new Client(
        { name: 'test', version: '1.0.0' },
        { versionNegotiation: { mode } }
    );
    await client.connect(
        new StdioClientTransport({ command: 'bun', args: [MCP_ENTRY], cwd: dir, stderr: 'ignore' })
    );
    return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { type: string; text: string }[])
        .map((c) => c.text)
        .join('\n');
    return { text, isError: result.isError === true };
}

function freePort(): Promise<number> {
    return new Promise((done) => {
        const srv = createServer();
        srv.listen(0, '127.0.0.1', () => {
            const port = (srv.address() as { port: number }).port;
            srv.close(() => done(port));
        });
    });
}

describe('burger-api-mcp', () => {
    it('serves the 2026-07-28 protocol', async () => {
        const client = await connect({ pin: '2026-07-28' });
        try {
            expect(client.getNegotiatedProtocolVersion()).toBe('2026-07-28');
            const { tools } = await client.listTools();
            expect(tools.map((t) => t.name).sort()).toEqual(TOOLS);
            for (const tool of tools) expect(tool.description!.length).toBeGreaterThan(20);
        } finally {
            await client.close();
        }
    }, 30_000);

    it('serves 2025 clients too', async () => {
        const client = await connect('legacy');
        try {
            const { tools } = await client.listTools();
            expect(tools.map((t) => t.name).sort()).toEqual(TOOLS);
        } finally {
            await client.close();
        }
    }, 30_000);

    it('reads the project without a dev server', async () => {
        const client = await connect({ pin: '2026-07-28' });
        try {
            const routes = await call(client, 'list_routes');
            expect(routes.isError).toBe(false);
            const parsed = JSON.parse(routes.text);
            expect(parsed.apiRoutes[0].routePath).toBe('/api/hello');
            expect(parsed.apiRoutes[0].methods).toEqual(['GET', 'POST']);

            const doctor = await call(client, 'run_doctor');
            expect(JSON.parse(doctor.text).checks.length).toBeGreaterThan(0);

            const info = JSON.parse((await call(client, 'project_info')).text);
            expect(info.name).toBe('mcp-test');
            expect(info.devServer.running).toBe(false);

            const route = await call(client, 'call_route', { method: 'GET', path: '/api/hello' });
            expect(route.isError).toBe(true);
            expect(route.text).toContain('burger-api dev');

            expect((await call(client, 'get_dev_logs')).text).toContain('burger-api dev');
        } finally {
            await client.close();
        }
    }, 30_000);

    it('works with a running dev server', async () => {
        const port = await freePort();
        const dev = Bun.spawn(['bun', CLI_ENTRY, 'dev', '--port', String(port)], {
            cwd: dir,
            stdout: 'ignore',
            stderr: 'ignore',
            ...treeKillSpawnOptions(),
        });
        const client = await connect({ pin: '2026-07-28' });
        try {
            const deadline = Date.now() + 30_000;
            for (;;) {
                const res = await fetch(`http://127.0.0.1:${port}/api/hello`).catch(() => null);
                if (res?.ok) break;
                if (Date.now() > deadline) throw new Error('dev server did not start');
                await Bun.sleep(200);
            }

            const info = JSON.parse((await call(client, 'project_info')).text);
            expect(info.devServer).toMatchObject({ running: true, port });

            const get = await call(client, 'call_route', {
                method: 'GET',
                path: '/api/hello',
                query: { name: 'Ada' },
            });
            expect(get.isError).toBe(false);
            expect(get.text).toContain('200');
            expect(get.text).toContain('{"hello":"Ada"}');

            const post = await call(client, 'call_route', {
                method: 'POST',
                path: '/api/hello',
                body: { a: 1 },
            });
            expect(post.text).toContain('201');
            expect(post.text).toContain('{"got":{"a":1}}');

            // Only the local dev server: no other host, ever.
            const outside = await call(client, 'call_route', {
                method: 'GET',
                path: '//example.com/x',
            });
            expect(outside.isError).toBe(true);
            const backslash = await call(client, 'call_route', { method: 'GET', path: '/\\example.com/x' });
            expect(backslash.isError).toBe(true);

            // A tampered url in dev.json never changes the host.
            const stateFile = join(dir, '.burger', 'dev.json');
            const state = JSON.parse(await Bun.file(stateFile).text());
            writeFileSync(stateFile, JSON.stringify({ ...state, url: 'http://example.com' }));
            const tampered = await call(client, 'call_route', { method: 'GET', path: '/api/hello' });
            expect(tampered.text).toContain('{"hello":"world"}');
            writeFileSync(stateFile, JSON.stringify({ ...state, port: 'x' }));
            expect((await call(client, 'call_route', { method: 'GET', path: '/api/hello' })).isError).toBe(true);
            writeFileSync(stateFile, JSON.stringify(state));

            const spec = JSON.parse((await call(client, 'get_openapi')).text);
            expect(Object.keys(spec.paths)).toContain('/api/hello');

            await Bun.sleep(400);
            expect((await call(client, 'get_dev_logs')).text).toContain('custom startup line');
        } finally {
            await client.close();
            await killTree(dev);
        }
    }, 60_000);
});
