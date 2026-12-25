/**
 * End-to-end tests for `serve()`: boot a real `node:http` server on port 0
 * and hit it with the global `fetch`/`WebSocket`, not synthetic in-process
 * calls. Runs on Node's `node:test` (this package targets plain Node) to
 * avoid the `@types/bun`/`@types/node` Request type clash.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import net from 'node:net';
import { spawn } from 'node:child_process';
import {
    existsSync,
    mkdtempSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Burger } from 'burger-api';
import type { RouteDefinition } from 'burger-api';
import { serve } from '../dist/src/index.js';

function listenOnFreePort(app: Burger): Promise<{
    baseUrl: string;
    close: () => Promise<void>;
}> {
    return new Promise((resolve, reject) => {
        const server = serve(app, { port: 0 });
        server.on('error', reject);
        server.on('listening', () => {
            const address = server.address() as AddressInfo;
            resolve({
                baseUrl: `http://127.0.0.1:${address.port}`,
                close: () =>
                    new Promise<void>((res, rej) => {
                        server.close((err) => (err ? rej(err) : res()));
                    }),
            });
        });
    });
}

/** Sends a raw HTTP/1.1 request and returns the full response text. */
function rawRequest(port: number, request: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const socket = net.connect(port, '127.0.0.1', () =>
            socket.write(request)
        );
        let data = '';
        socket.setEncoding('utf8');
        socket.on('data', (chunk) => (data += chunk));
        socket.on('end', () => resolve(data));
        socket.on('error', reject);
        socket.setTimeout(2000, () => {
            socket.destroy();
            resolve(data);
        });
    });
}

const apiRoutes: RouteDefinition[] = [
    {
        path: '/api/hello',
        handlers: {
            GET: () => Response.json({ message: 'hello' }),
        },
    },
    {
        path: '/api/echo',
        handlers: {
            POST: async (ctx) => {
                const body = await ctx.request.json();
                return Response.json(body, { status: 201 });
            },
        },
    },
];

describe('serve() — plain HTTP', () => {
    test('handles GET/POST/404 over a real node:http server', async () => {
        const app = new Burger({ apiRoutes });
        const { baseUrl, close } = await listenOnFreePort(app);
        try {
            const res1 = await fetch(`${baseUrl}/api/hello`);
            assert.equal(res1.status, 200);
            assert.deepEqual(await res1.json(), { message: 'hello' });

            const res2 = await fetch(`${baseUrl}/api/echo`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ a: 1 }),
            });
            assert.equal(res2.status, 201);
            assert.deepEqual(await res2.json(), { a: 1 });

            const res3 = await fetch(`${baseUrl}/api/nope`);
            assert.equal(res3.status, 404);
        } finally {
            await close();
        }
    });

    test('an app with no WebSocket routes still just works as plain HTTP', async () => {
        const app = new Burger({ apiRoutes });
        const { baseUrl, close } = await listenOnFreePort(app);
        try {
            const res = await fetch(`${baseUrl}/api/hello`);
            assert.equal(res.status, 200);
        } finally {
            await close();
        }
    });
});

describe('serve() — request target and Host validation', () => {
    function makeProxyApp(): Burger {
        return new Burger({
            apiRoutes: [
                {
                    path: '/public',
                    handlers: {
                        GET: (ctx) =>
                            Response.json({ route: 'public', url: ctx.url }),
                    },
                },
                {
                    path: '/admin',
                    handlers: {
                        GET: () => Response.json({ route: 'ADMIN' }),
                    },
                },
            ],
        });
    }

    test('a path in Host cannot override the request target', async () => {
        const { baseUrl, close } = await listenOnFreePort(makeProxyApp());
        const port = Number(new URL(baseUrl).port);
        try {
            const response = await rawRequest(
                port,
                'GET /public HTTP/1.1\r\nHost: example.com/admin?\r\nConnection: close\r\n\r\n'
            );
            assert.match(response, /^HTTP\/1\.1 400 /);
            assert.ok(!response.includes('ADMIN'));
        } finally {
            await close();
        }
    });

    test('absolute-form targets route by pathname, not the full URL', async () => {
        const { baseUrl, close } = await listenOnFreePort(makeProxyApp());
        const port = Number(new URL(baseUrl).port);
        try {
            const response = await rawRequest(
                port,
                'GET http://example.com/public HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n'
            );
            assert.match(response, /^HTTP\/1\.1 200 /);
            assert.ok(response.includes('"route":"public"'));
            assert.ok(response.includes('"url":"http://example.com/public"'));
        } finally {
            await close();
        }
    });

    test('an invalid Host gets 400 instead of a thrown 500', async () => {
        const { baseUrl, close } = await listenOnFreePort(makeProxyApp());
        const port = Number(new URL(baseUrl).port);
        try {
            const response = await rawRequest(
                port,
                'GET /public HTTP/1.1\r\nHost: a b\r\nConnection: close\r\n\r\n'
            );
            assert.match(response, /^HTTP\/1\.1 400 /);
        } finally {
            await close();
        }
    });

    test('accepts an IPv6 Host with a port', async () => {
        const { baseUrl, close } = await listenOnFreePort(makeProxyApp());
        const port = Number(new URL(baseUrl).port);
        try {
            const response = await rawRequest(
                port,
                'GET /public HTTP/1.1\r\nHost: [::1]:3000\r\nConnection: close\r\n\r\n'
            );
            assert.match(response, /^HTTP\/1\.1 200 /);
            assert.ok(response.includes('"route":"public"'));
        } finally {
            await close();
        }
    });
});

describe('serve() — client disconnect', () => {
    test('aborts the request and cancels the body stream', async () => {
        let ticks = 0;
        let aborted = false;
        let cancelled = false;
        let markAborted!: () => void;
        let markCancelled!: () => void;
        const abortSeen = new Promise<void>((resolve) => {
            markAborted = resolve;
        });
        const cancelSeen = new Promise<void>((resolve) => {
            markCancelled = resolve;
        });

        const app = new Burger({
            apiRoutes: [
                {
                    path: '/api/sse',
                    handlers: {
                        GET: (ctx) => {
                            ctx.request.signal.addEventListener(
                                'abort',
                                () => {
                                    aborted = true;
                                    markAborted();
                                },
                                { once: true }
                            );
                            return new Response(
                                new ReadableStream({
                                    async pull(controller) {
                                        ticks++;
                                        await new Promise((r) =>
                                            setTimeout(r, 10)
                                        );
                                        controller.enqueue(
                                            new TextEncoder().encode(
                                                'data: x\n\n'
                                            )
                                        );
                                    },
                                    cancel() {
                                        cancelled = true;
                                        markCancelled();
                                    },
                                }),
                                {
                                    headers: {
                                        'content-type': 'text/event-stream',
                                    },
                                }
                            );
                        },
                    },
                },
            ],
        });

        const { baseUrl, close } = await listenOnFreePort(app);
        const port = Number(new URL(baseUrl).port);
        const socket = net.connect(port, '127.0.0.1', () => {
            socket.write(
                'GET /api/sse HTTP/1.1\r\nHost: localhost\r\n\r\n'
            );
        });
        try {
            await new Promise<void>((resolve, reject) => {
                socket.once('data', () => resolve());
                socket.once('error', reject);
                setTimeout(resolve, 1000);
            });
            socket.destroy();

            await Promise.race([
                abortSeen,
                new Promise((r) => setTimeout(r, 1000)),
            ]);
            assert.equal(aborted, true);

            await Promise.race([
                cancelSeen,
                new Promise((r) => setTimeout(r, 1000)),
            ]);
            assert.equal(cancelled, true);

            const after = ticks;
            await new Promise((r) => setTimeout(r, 100));
            assert.ok(
                ticks <= after + 1,
                `stream kept pulling after disconnect: ${after} -> ${ticks}`
            );
        } finally {
            socket.destroy();
            await close();
        }
    });
});

describe('serve() — request body', () => {
    // Reports what the app sees: whether the body is null, and its text.
    const probe = async (ctx: { request: Request }) => {
        const body = ctx.request.body;
        const text = body === null ? null : await ctx.request.text();
        return Response.json({ bodyNull: body === null, text });
    };
    const bodyApp = () =>
        new Burger({
            apiRoutes: [
                {
                    path: '/api/body',
                    handlers: {
                        POST: probe,
                        PUT: probe,
                        DELETE: probe,
                        OPTIONS: probe,
                    },
                },
            ],
        });

    async function send(
        port: number,
        head: string,
        payload = ''
    ): Promise<{ bodyNull: boolean; text: string | null }> {
        const raw = await rawRequest(
            port,
            `${head}\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n${payload}`
        );
        const json = raw.match(/\{.*\}/);
        assert.ok(json, `no JSON in response:\n${raw}`);
        return JSON.parse(json[0]);
    }

    test('a request without a body has a null body', async () => {
        const { baseUrl, close } = await listenOnFreePort(bodyApp());
        const port = Number(new URL(baseUrl).port);
        try {
            for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
                assert.deepEqual(
                    await send(port, `${method} /api/body HTTP/1.1`),
                    { bodyNull: true, text: null },
                    `${method} without a body`
                );
            }
            assert.deepEqual(
                await send(port, 'POST /api/body HTTP/1.1\r\nContent-Length: 0'),
                { bodyNull: true, text: null },
                'POST with Content-Length: 0'
            );
        } finally {
            await close();
        }
    });

    test('a request with a body keeps it, sized or chunked', async () => {
        const { baseUrl, close } = await listenOnFreePort(bodyApp());
        const port = Number(new URL(baseUrl).port);
        try {
            assert.deepEqual(
                await send(
                    port,
                    'POST /api/body HTTP/1.1\r\nContent-Length: 3',
                    'abc'
                ),
                { bodyNull: false, text: 'abc' }
            );
            assert.deepEqual(
                await send(
                    port,
                    'POST /api/body HTTP/1.1\r\nTransfer-Encoding: chunked',
                    '3\r\nabc\r\n0\r\n\r\n'
                ),
                { bodyNull: false, text: 'abc' }
            );
        } finally {
            await close();
        }
    });
});

describe('serve() — WebSocket bridge', () => {
    test('wires WebSocket routes automatically via createNodeWsBridge', async () => {
        const clients = new Set<{ send(data: string): void }>();
        const app = new Burger({
            apiRoutes,
            wsRoutes: [
                {
                    path: '/chat',
                    handlers: {
                        open(ws) {
                            clients.add(ws);
                            ws.sendText('connected');
                        },
                        message(ws, message) {
                            for (const client of clients) {
                                if (client !== ws) client.send(String(message));
                            }
                        },
                        close(ws) {
                            clients.delete(ws);
                        },
                    },
                },
            ],
        });

        const { baseUrl, close } = await listenOnFreePort(app);
        try {
            const wsUrl = baseUrl.replace('http://', 'ws://') + '/chat';

            const connect = () =>
                new Promise<{ ws: WebSocket; received: string[] }>(
                    (resolve, reject) => {
                        const ws = new WebSocket(wsUrl);
                        const received: string[] = [];
                        ws.addEventListener('message', (e) =>
                            received.push(String(e.data))
                        );
                        ws.addEventListener('open', () =>
                            resolve({ ws, received })
                        );
                        ws.addEventListener('error', reject);
                    }
                );

            const a = await connect();
            const b = await connect();
            await new Promise((r) => setTimeout(r, 100));

            a.ws.send('hello from a');
            await new Promise((r) => setTimeout(r, 200));

            assert.deepEqual(a.received, ['connected']);
            assert.deepEqual(b.received, ['connected', 'hello from a']);

            a.ws.close();
            b.ws.close();
        } finally {
            await close();
        }
    });
});

describe('serve() — response headers and HEAD', () => {
    test('keeps every Set-Cookie header', async () => {
        const app = new Burger({
            apiRoutes: [
                {
                    path: '/api/cookies',
                    handlers: {
                        GET: () => {
                            const headers = new Headers();
                            headers.append('set-cookie', 'a=1; Path=/');
                            headers.append('set-cookie', 'b=2; Path=/');
                            return new Response('ok', { headers });
                        },
                    },
                },
            ],
        });
        const { baseUrl, close } = await listenOnFreePort(app);
        try {
            const res = await fetch(`${baseUrl}/api/cookies`);
            assert.deepEqual(res.headers.getSetCookie(), [
                'a=1; Path=/',
                'b=2; Path=/',
            ]);
        } finally {
            await close();
        }
    });

    test('HEAD sends no body and cancels a never-ending stream', async () => {
        let cancelled = false;
        const app = new Burger({
            apiRoutes: [
                {
                    path: '/api/events',
                    handlers: {
                        GET: () =>
                            new Response(
                                new ReadableStream({
                                    pull: () =>
                                        new Promise((r) => setTimeout(r, 5)),
                                    cancel() {
                                        cancelled = true;
                                    },
                                }),
                                {
                                    headers: {
                                        'content-type': 'text/event-stream',
                                    },
                                }
                            ),
                    },
                },
            ],
        });
        const { baseUrl, close } = await listenOnFreePort(app);
        try {
            const res = await fetch(`${baseUrl}/api/events`, {
                method: 'HEAD',
                signal: AbortSignal.timeout(2000),
            });
            assert.equal(res.status, 200);
            assert.equal(res.headers.get('content-type'), 'text/event-stream');
            assert.equal(await res.text(), '');
            for (let i = 0; i < 50 && !cancelled; i++) {
                await new Promise((r) => setTimeout(r, 10));
            }
            assert.equal(cancelled, true);
        } finally {
            await close();
        }
    });
});

describe('serve() — form bodies', () => {
    // A minimal Standard Schema: `name` text and an `upload` file.
    const formSchema = {
        '~standard': {
            version: 1 as const,
            vendor: 'test',
            validate(value: unknown) {
                const v = value as Record<string, unknown> | undefined;
                if (typeof v?.name !== 'string' || !(v.upload instanceof File)) {
                    return { issues: [{ message: 'name and upload required' }] };
                }
                return { value: v };
            },
        },
    };
    const formApp = () =>
        new Burger({
            apiRoutes: [
                {
                    path: '/api/upload',
                    handlers: {
                        POST: async (ctx: any) => {
                            const { name, upload } = ctx.validated.form;
                            return Response.json({
                                name,
                                file: upload.name,
                                text: await upload.text(),
                            });
                        },
                    },
                    schema: { POST: { form: formSchema } },
                } as unknown as RouteDefinition,
            ],
        });

    test('validates a multipart upload', async () => {
        const { baseUrl, close } = await listenOnFreePort(formApp());
        try {
            const form = new FormData();
            form.set('name', 'Ada');
            form.set('upload', new File(['hello'], 'hi.txt'));
            const res = await fetch(`${baseUrl}/api/upload`, {
                method: 'POST',
                body: form,
            });
            assert.equal(res.status, 200);
            assert.deepEqual(await res.json(), {
                name: 'Ada',
                file: 'hi.txt',
                text: 'hello',
            });

            const missing = new FormData();
            missing.set('name', 'Ada');
            const bad = await fetch(`${baseUrl}/api/upload`, {
                method: 'POST',
                body: missing,
            });
            assert.equal(bad.status, 422);
        } finally {
            await close();
        }
    });
});

describe('serve() — shutdown options', () => {
    test('shutdown: false installs no signal handlers', async () => {
        const beforeTerm = process.listenerCount('SIGTERM');
        const beforeInt = process.listenerCount('SIGINT');
        const app = new Burger({ apiRoutes });
        const server = serve(app, { port: 0, shutdown: false });
        try {
            await new Promise<void>((res) => server.once('listening', () => res()));
            assert.equal(process.listenerCount('SIGTERM'), beforeTerm);
            assert.equal(process.listenerCount('SIGINT'), beforeInt);
        } finally {
            await new Promise<void>((res) => server.close(() => res()));
        }
        assert.equal(process.listenerCount('SIGTERM'), beforeTerm);
    });

    test('installs signal handlers and removes them when the server closes', async () => {
        const beforeTerm = process.listenerCount('SIGTERM');
        const beforeInt = process.listenerCount('SIGINT');
        const app = new Burger({ apiRoutes });
        const server = serve(app, { port: 0 });
        try {
            await new Promise<void>((res) => server.once('listening', () => res()));
            assert.equal(process.listenerCount('SIGTERM'), beforeTerm + 1);
            assert.equal(process.listenerCount('SIGINT'), beforeInt + 1);
        } finally {
            await new Promise<void>((res) => server.close(() => res()));
        }
        assert.equal(process.listenerCount('SIGTERM'), beforeTerm);
        assert.equal(process.listenerCount('SIGINT'), beforeInt);
    });

    test('rejects invalid shutdown timing at startup', () => {
        const app = new Burger({ apiRoutes });
        assert.throws(
            () => serve(app, { port: 0, shutdown: { timeout: -1 } }),
            /\[burger-api\] Invalid shutdown\.timeout/
        );
        assert.throws(
            () => serve(app, { port: 0, shutdown: { delay: Number.NaN } }),
            /\[burger-api\] Invalid shutdown\.delay/
        );
    });
});

const repoRoot = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '..',
    '..',
    '..'
);
const coreEntry = pathToFileURL(
    join(repoRoot, 'packages', 'burger-api', 'dist', 'src', 'index.js')
).href;
const nodeServerEntry = pathToFileURL(
    join(repoRoot, 'packages', 'node-server', 'dist', 'src', 'index.js')
).href;

function makeChildScript(body: string): string {
    return [
        `import { Burger } from ${JSON.stringify(coreEntry)};`,
        "import { serve } from " + JSON.stringify(nodeServerEntry) + ';',
        "import { writeFileSync } from 'node:fs';",
        'const port = Number(process.env.PORT);',
        'const marker = process.env.MARKER;',
        body,
    ].join('\n');
}

async function startChild(script: string, env: Record<string, string>) {
    const dir = mkdtempSync(join(tmpdir(), 'burger-node-shutdown-'));
    const file = join(dir, 'app.mjs');
    writeFileSync(file, script);
    const child = spawn(process.execPath, [file], {
        cwd: dir,
        env: { ...process.env, ...env },
        stdio: 'pipe',
    });
    let output = '';
    child.stdout?.on('data', (chunk) => {
        output += String(chunk);
    });
    child.stderr?.on('data', (chunk) => {
        output += String(chunk);
    });
    const exited = new Promise<number | null>((resolveExit) => {
        child.once('exit', (code) => resolveExit(code));
    });
    const cleanup = async () => {
        try {
            child.kill('SIGKILL');
        } catch {
            // Already exited.
        }
        await exited.catch(() => {});
        rmSync(dir, { recursive: true, force: true });
    };
    return { child, dir, exited, cleanup, output: () => output };
}

async function waitForChildReady(
    base: string,
    exited: Promise<number | null>
): Promise<void> {
    let exitedEarly = false;
    void exited.then(() => {
        exitedEarly = true;
    });
    const deadline = performance.now() + 10_000;
    while (performance.now() < deadline) {
        if (exitedEarly) {
            throw new Error('child exited early');
        }
        try {
            const res = await fetch(`${base}/api/fast`);
            if (res.ok) return;
        } catch {
            // Not listening yet.
        }
        await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('child did not become ready');
}

const describeSignals = process.platform === 'win32' ? describe.skip : describe;

describeSignals(
    'serve() — signal shutdown',
    () => {
        test('completes a running response, runs cleanup, and exits 0 on SIGTERM', async () => {
            const port = await getFreePort();
            const marker = join(tmpdir(), `burger-node-marker-${Date.now()}`);
            const script = makeChildScript(
                [
                    'const app = new Burger({',
                    '    apiRoutes: [',
                    "        { path: '/api/fast', handlers: { GET: () => new Response('ready') } },",
                    "        { path: '/api/slow', handlers: { GET: async () => {",
                    '            await new Promise((r) => setTimeout(r, 500));',
                    "            return new Response('complete');",
                    '        } } },',
                    '    ],',
                    '});',
                    "app.provide('svc', 'ok', { onStop: () => { if (marker) writeFileSync(marker, 'stopped'); } });",
                    "serve(app, { port, shutdown: { timeout: 5 } });",
                ].join('\n')
            );
            const child = await startChild(script, {
                PORT: String(port),
                MARKER: marker,
            });
            try {
                const base = `http://127.0.0.1:${port}`;
                await waitForChildReady(base, child.exited);
                const slow = fetch(`${base}/api/slow`);
                await new Promise((r) => setTimeout(r, 120));
                child.child.kill('SIGTERM');
                const res = await slow;
                assert.equal(await res.text(), 'complete');
                assert.equal(await child.exited, 0);
                assert.equal(existsSync(marker), true);
            } catch (err) {
                throw new Error(
                    `${err instanceof Error ? err.message : String(err)}\n${child.output()}`
                );
            } finally {
                await child.cleanup();
                rmSync(marker, { force: true });
            }
        });

        test('closes open WebSockets with code 1001', async () => {
            const port = await getFreePort();
            const script = makeChildScript(
                [
                    'const app = new Burger({',
                    '    apiRoutes: [',
                    "        { path: '/api/fast', handlers: { GET: () => new Response('ready') } },",
                    '    ],',
                    '    wsRoutes: [',
                    "        { path: '/ws', handlers: { message(ws, msg) { ws.sendText(String(msg)); } } },",
                    '    ],',
                    '});',
                    'serve(app, { port, shutdown: { timeout: 5 } });',
                ].join('\n')
            );
            const child = await startChild(script, { PORT: String(port) });
            try {
                const base = `http://127.0.0.1:${port}`;
                await waitForChildReady(base, child.exited);
                const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
                await new Promise<void>((res, rej) => {
                    ws.onopen = () => res();
                    ws.onerror = () => rej(new Error('ws open failed'));
                });
                const closed = new Promise<number>((res) => {
                    ws.onclose = (event) => res(event.code);
                });
                child.child.kill('SIGTERM');
                const code = await Promise.race([
                    closed,
                    new Promise<number>((res) =>
                        setTimeout(() => res(-1), 3000)
                    ),
                ]);
                assert.equal(code, 1001);
                assert.equal(await child.exited, 0);
            } catch (err) {
                throw new Error(
                    `${err instanceof Error ? err.message : String(err)}\n${child.output()}`
                );
            } finally {
                await child.cleanup();
            }
        });

        test('does not wait for an idle keep-alive connection', async () => {
            const port = await getFreePort();
            const script = makeChildScript(
                [
                    'const app = new Burger({',
                    '    apiRoutes: [',
                    "        { path: '/api/fast', handlers: { GET: () => new Response('ready') } },",
                    '    ],',
                    '});',
                    'serve(app, { port, shutdown: { timeout: 5 } });',
                ].join('\n')
            );
            const child = await startChild(script, { PORT: String(port) });
            let socket: net.Socket | undefined;
            try {
                const base = `http://127.0.0.1:${port}`;
                await waitForChildReady(base, child.exited);
                socket = net.connect(port, '127.0.0.1');
                await new Promise<void>((res, rej) => {
                    socket!.once('connect', () => res());
                    socket!.once('error', rej);
                });
                await new Promise<void>((res) => {
                    let data = '';
                    socket!.on('data', (chunk) => {
                        data += chunk.toString();
                        if (data.includes('ready')) res();
                    });
                    socket!.write(
                        'GET /api/fast HTTP/1.1\r\nHost: localhost\r\nConnection: keep-alive\r\n\r\n'
                    );
                });
                const started = Date.now();
                child.child.kill('SIGTERM');
                assert.equal(await child.exited, 0);
                assert.ok(Date.now() - started < 1000);
            } catch (err) {
                throw new Error(
                    `${err instanceof Error ? err.message : String(err)}\n${child.output()}`
                );
            } finally {
                socket?.destroy();
                await child.cleanup();
            }
        });

        test('forces close and exits 1 after the timeout', async () => {
            const port = await getFreePort();
            const script = makeChildScript(
                [
                    'const app = new Burger({',
                    '    apiRoutes: [',
                    "        { path: '/api/fast', handlers: { GET: () => new Response('ready') } },",
                    "        { path: '/api/slow', handlers: { GET: async () => {",
                    '            await new Promise((r) => setTimeout(r, 2000));',
                    "            return new Response('late');",
                    '        } } },',
                    '    ],',
                    '});',
                    'serve(app, { port, shutdown: { timeout: 0.2 } });',
                ].join('\n')
            );
            const child = await startChild(script, { PORT: String(port) });
            try {
                const base = `http://127.0.0.1:${port}`;
                await waitForChildReady(base, child.exited);
                const slow = fetch(`${base}/api/slow`).catch(() => null);
                await new Promise((r) => setTimeout(r, 120));
                const started = Date.now();
                child.child.kill('SIGTERM');
                assert.equal(await child.exited, 1);
                assert.ok(Date.now() - started < 1500);
                await slow;
            } catch (err) {
                throw new Error(
                    `${err instanceof Error ? err.message : String(err)}\n${child.output()}`
                );
            } finally {
                await child.cleanup();
            }
        });
    }
);

async function getFreePort(): Promise<number> {
    return await new Promise((resolvePort, reject) => {
        const server = net.createServer();
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const address = server.address();
            if (!address || typeof address === 'string') {
                server.close();
                reject(new Error('Failed to get port'));
                return;
            }
            const { port } = address;
            server.close((err) => (err ? reject(err) : resolvePort(port)));
        });
    });
}
