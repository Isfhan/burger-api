/**
 * Graceful shutdown: `burger.stop()` works on every platform, drains running
 * requests, closes idle keep-alive sockets and WebSockets, runs provider
 * cleanup in reverse order, and forces close after the timeout. Signal tests
 * are skipped on Windows because it cannot deliver SIGTERM.
 */
import { describe, it, expect, afterEach, spyOn } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Burger } from '../../src/index';
import { freePort } from '../free-port';

const apps: Burger[] = [];
const dirs: string[] = [];

afterEach(async () => {
    while (apps.length > 0) {
        await apps.pop()!.stop();
    }
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

function track(app: Burger): Burger {
    apps.push(app);
    return app;
}

const basicRoutes = [
    {
        path: '/api/ping',
        handlers: { GET: () => new Response('ok') },
    },
];

describe('burger.stop()', () => {
    it('runs service cleanup in reverse order and only once', async () => {
        const events: string[] = [];
        const app = track(new Burger({ apiRoutes: basicRoutes }));
        app.provide(
            'one',
            { name: 'one' },
            {
                onStop: async (service) => {
                    events.push(`stop:${service.name}`);
                },
            }
        );
        app.provide(
            'two',
            { name: 'two' },
            {
                onStop: (service) => {
                    events.push(`stop:${service.name}`);
                },
            }
        );
        app.provide('three', { name: 'three' });

        await app.stop();
        await app.stop();

        expect(events).toEqual(['stop:two', 'stop:one']);
    });

    it('logs a failing cleanup and still runs the rest', async () => {
        const events: string[] = [];
        const errors: string[] = [];
        const error = spyOn(console, 'error').mockImplementation((...args) => {
            errors.push(args.map((arg) => String(arg)).join(' '));
        });
        try {
            const app = track(new Burger({ apiRoutes: basicRoutes }));
            app.provide(
                'first',
                null,
                {
                    onStop: () => {
                        events.push('first');
                    },
                }
            );
            app.provide(
                'broken',
                null,
                {
                    onStop: () => {
                        throw new Error('boom');
                    },
                }
            );
            app.provide(
                'last',
                null,
                {
                    onStop: async () => {
                        events.push('last');
                    },
                }
            );

            await app.stop();

            expect(events).toEqual(['last', 'first']);
            expect(errors.join('\n')).toContain(
                'Service cleanup failed for "broken"'
            );
        } finally {
            error.mockRestore();
        }
    });

    it('works before serve() and only runs cleanup', async () => {
        const events: string[] = [];
        const app = new Burger({
            shutdown: { delay: 5, timeout: 5 },
            apiRoutes: basicRoutes,
        });
        app.provide(
            'svc',
            null,
            {
                onStop: () => {
                    events.push('cleanup');
                },
            }
        );

        const started = Date.now();
        await app.stop();
        const elapsed = Date.now() - started;

        expect(events).toEqual(['cleanup']);
        expect(elapsed).toBeLessThan(500);
        expect(app.isStopping()).toBe(true);
    });

    it('lets an in-flight request finish and refuses new connections', async () => {
        let cleanupRan = false;
        const app = track(
            new Burger({
                shutdown: { timeout: 5 },
                apiRoutes: [
                    {
                        path: '/api/slow',
                        handlers: {
                            GET: async () => {
                                await Bun.sleep(200);
                                return new Response('complete');
                            },
                        },
                    },
                ],
            })
        );
        app.provide(
            'svc',
            null,
            {
                onStop: () => {
                    cleanupRan = true;
                },
            }
        );
        const port = await app.serve(0);

        const slow = fetch(`http://127.0.0.1:${port}/api/slow`);
        await Bun.sleep(40);
        const stopped = app.stop();
        await Bun.sleep(30);

        await expect(
            fetch(`http://127.0.0.1:${port}/api/slow`)
        ).rejects.toThrow();

        const res = await slow;
        expect(await res.text()).toBe('complete');
        await stopped;
        expect(cleanupRan).toBe(true);
    });

    it('closes an idle keep-alive connection instead of waiting for the timeout', async () => {
        const app = track(
            new Burger({
                shutdown: { timeout: 5 },
                apiRoutes: [
                    {
                        path: '/api/fast',
                        handlers: { GET: () => new Response('fast-ok') },
                    },
                ],
            })
        );
        const port = await app.serve(0);
        const net = await import('node:net');
        const socket = net.connect(port, '127.0.0.1');
        await new Promise<void>((resolve) => socket.once('connect', resolve));
        let socketClosed = false;
        socket.on('close', () => {
            socketClosed = true;
        });
        await new Promise<void>((resolve) => {
            let data = '';
            socket.on('data', (chunk) => {
                data += chunk.toString();
                if (data.includes('fast-ok')) resolve();
            });
            socket.write(
                'GET /api/fast HTTP/1.1\r\nHost: localhost\r\nConnection: keep-alive\r\n\r\n'
            );
        });

        const started = Date.now();
        await app.stop();
        const elapsed = Date.now() - started;
        for (let i = 0; i < 20 && !socketClosed; i++) {
            await Bun.sleep(10);
        }

        expect(elapsed).toBeLessThan(1000);
        expect(socketClosed).toBe(true);
        socket.destroy();
    });

    it('closes open WebSockets with code 1001', async () => {
        const app = track(
            new Burger({
                shutdown: { timeout: 5 },
                apiRoutes: basicRoutes,
                wsRoutes: [
                    {
                        path: '/ws/echo',
                        handlers: {
                            message(ws, message) {
                                ws.sendText(String(message));
                            },
                        },
                    },
                ],
            })
        );
        const port = await app.serve(0);
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/echo`);
        await new Promise<void>((resolve, reject) => {
            ws.onopen = () => resolve();
            ws.onerror = () => reject(new Error('WebSocket failed to open'));
        });
        const closed = new Promise<{ code: number }>((resolve) => {
            ws.onclose = (event) => resolve({ code: event.code });
        });

        const started = Date.now();
        await app.stop();
        const event = await Promise.race([
            closed,
            Bun.sleep(1000).then(() => null),
        ]);

        expect(event).not.toBeNull();
        expect(event!.code).toBe(1001);
        expect(Date.now() - started).toBeLessThan(1000);
    });

    it('forces close after the timeout and still runs cleanup', async () => {
        let cleanupRan = false;
        const app = track(
            new Burger({
                shutdown: { timeout: 0.2 },
                apiRoutes: [
                    {
                        path: '/api/hang',
                        handlers: {
                            GET: async () => {
                                await Bun.sleep(2000);
                                return new Response('late');
                            },
                        },
                    },
                ],
            })
        );
        app.provide(
            'svc',
            null,
            {
                onStop: () => {
                    cleanupRan = true;
                },
            }
        );
        const port = await app.serve(0);

        const slow = fetch(`http://127.0.0.1:${port}/api/hang`).then(
            async (res) => ({ status: res.status, text: await res.text() }),
            (error: unknown) => ({ error: String(error) })
        );
        await Bun.sleep(50);

        const started = Date.now();
        await app.stop();
        const elapsed = Date.now() - started;
        const outcome = await slow;

        expect(elapsed).toBeLessThan(1000);
        expect('error' in outcome).toBe(true);
        expect(cleanupRan).toBe(true);
    });

    it('marks the app stopping at once and waits delay before closing the listener', async () => {
        let app!: Burger;
        app = track(
            new Burger({
                shutdown: { delay: 0.25, timeout: 2 },
                apiRoutes: [
                    {
                        path: '/api/state',
                        handlers: {
                            GET: (ctx) =>
                                Response.json({
                                    ctxStopping: ctx.isStopping,
                                }),
                        },
                    },
                ],
            })
        );
        const port = await app.serve(0);
        expect(app.isStopping()).toBe(false);

        const stopped = app.stop();
        expect(app.isStopping()).toBe(true);
        const res = await fetch(`http://127.0.0.1:${port}/api/state`);
        expect(await res.json()).toEqual({
            ctxStopping: true,
        });
        await stopped;
    });

    it('keeps stopping state per app', async () => {
        const appA = track(new Burger({ apiRoutes: basicRoutes }));
        const appB = track(new Burger({ apiRoutes: basicRoutes }));
        void appA.stop();
        expect(appA.isStopping()).toBe(true);
        expect(appB.isStopping()).toBe(false);
    });

    it('a stopped app can be served again', async () => {
        const app = track(new Burger({ apiRoutes: basicRoutes }));
        await app.serve(0);
        await app.stop();
        const port = await app.serve(0);
        expect(app.isStopping()).toBe(false);
        const res = await fetch(`http://127.0.0.1:${port}${basicRoutes[0]!.path}`);
        expect(res.status).toBe(200);
    });

    it('gives up on a cleanup that never finishes', async () => {
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        const app = new Burger({
            shutdown: { timeout: 0.05 },
            apiRoutes: basicRoutes,
        });
        app.provide('stuck', 1, { onStop: () => new Promise(() => {}) });
        await app.stop();
        expect(String(errors.mock.calls[0])).toContain('did not finish');
        errors.mockRestore();
    });

    it('shutdown: false installs no signal handlers; stop removes installed handlers', async () => {
        const beforeTerm = process.listenerCount('SIGTERM');
        const beforeInt = process.listenerCount('SIGINT');

        const disabled = new Burger({
            shutdown: false,
            apiRoutes: basicRoutes,
        });
        await disabled.serve(0);
        expect(process.listenerCount('SIGTERM')).toBe(beforeTerm);
        expect(process.listenerCount('SIGINT')).toBe(beforeInt);
        await disabled.stop();
        expect(process.listenerCount('SIGTERM')).toBe(beforeTerm);

        const enabled = track(new Burger({ apiRoutes: basicRoutes }));
        await enabled.serve(0);
        expect(process.listenerCount('SIGTERM')).toBe(beforeTerm + 1);
        expect(process.listenerCount('SIGINT')).toBe(beforeInt + 1);
        await enabled.stop();
        expect(process.listenerCount('SIGTERM')).toBe(beforeTerm);
        expect(process.listenerCount('SIGINT')).toBe(beforeInt);
    });

    it('validates shutdown timing at startup', () => {
        expect(
            () => new Burger({ shutdown: { timeout: -1 } })
        ).toThrow('[burger-api] Invalid shutdown.timeout');
        expect(() => new Burger({ shutdown: { delay: Number.NaN } })).toThrow(
            '[burger-api] Invalid shutdown.delay'
        );
        expect(
            () =>
                new Burger({
                    shutdown: 'yes' as unknown as false,
                })
        ).toThrow('[burger-api] Invalid shutdown option');
    });
});

const sourceIndex = join(import.meta.dir, '..', '..', 'src', 'index.ts');

function childSource(body: string): string {
    return [
        `import { Burger } from ${JSON.stringify(sourceIndex)};`,
        "import { writeFileSync } from 'node:fs';",
        'const marker = process.env.MARKER;',
        body,
    ].join('\n');
}

async function waitForReady(base: string): Promise<void> {
    const deadline = performance.now() + 10_000;
    while (performance.now() < deadline) {
        try {
            const res = await fetch(`${base}/api/fast`);
            if (res.ok) return;
        } catch {
            // Not listening yet.
        }
        await Bun.sleep(50);
    }
    throw new Error('child server did not become ready');
}

describe.skipIf(process.platform === 'win32')(
    'serve() signal shutdown',
    () => {
        it('completes a running response, runs cleanup, and exits 0 on SIGTERM', async () => {
            const dir = mkdtempSync(join(tmpdir(), 'burger-shutdown-'));
            dirs.push(dir);
            const fixture = join(dir, 'app.ts');
            writeFileSync(
                fixture,
                childSource(
                    [
                        'const app = new Burger({',
                        '    shutdown: { timeout: 5 },',
                        '    apiRoutes: [',
                        "        { path: '/api/fast', handlers: { GET: () => new Response('ready') } },",
                        "        { path: '/api/slow', handlers: { GET: async () => {",
                        '            await Bun.sleep(500);',
                        "            return new Response('complete');",
                        '        } } },',
                        '    ],',
                        '});',
                        "app.provide('svc', 'ok', { onStop: () => { if (marker) writeFileSync(marker, 'stopped'); } });",
                        'await app.serve(Number(process.env.PORT));',
                    ].join('\n')
                )
            );
            const port = await freePort();
            const marker = join(dir, 'marker.txt');
            const child = Bun.spawn([process.execPath, fixture], {
                env: { ...process.env, PORT: String(port), MARKER: marker },
                stdout: 'pipe',
                stderr: 'pipe',
            });
            try {
                const base = `http://127.0.0.1:${port}`;
                await waitForReady(base);

                const slow = fetch(`${base}/api/slow`);
                await Bun.sleep(120);
                process.kill(child.pid, 'SIGTERM');

                const res = await slow;
                expect(await res.text()).toBe('complete');
                expect(await child.exited).toBe(0);
                expect(existsSync(marker)).toBe(true);
            } finally {
                try {
                    child.kill('SIGKILL');
                } catch {
                    // Already exited.
                }
            }
        });

        it('forces close and exits 1 when the timeout passes', async () => {
            const dir = mkdtempSync(join(tmpdir(), 'burger-shutdown-'));
            dirs.push(dir);
            const fixture = join(dir, 'app.ts');
            writeFileSync(
                fixture,
                childSource(
                    [
                        'const app = new Burger({',
                        '    shutdown: { timeout: 0.2 },',
                        '    apiRoutes: [',
                        "        { path: '/api/fast', handlers: { GET: () => new Response('ready') } },",
                        "        { path: '/api/slow', handlers: { GET: async () => {",
                        '            await Bun.sleep(2000);',
                        "            return new Response('late');",
                        '        } } },',
                        '    ],',
                        '});',
                        'await app.serve(Number(process.env.PORT));',
                    ].join('\n')
                )
            );
            const port = await freePort();
            const child = Bun.spawn([process.execPath, fixture], {
                env: { ...process.env, PORT: String(port) },
                stdout: 'pipe',
                stderr: 'pipe',
            });
            try {
                const base = `http://127.0.0.1:${port}`;
                await waitForReady(base);

                const slow = fetch(`${base}/api/slow`).catch(() => null);
                await Bun.sleep(120);
                const started = Date.now();
                process.kill(child.pid, 'SIGTERM');

                expect(await child.exited).toBe(1);
                expect(Date.now() - started).toBeLessThan(1500);
                await slow;
            } finally {
                try {
                    child.kill('SIGKILL');
                } catch {
                    // Already exited.
                }
            }
        });

        /** Runs `body` as a program, sends SIGTERM during a slow request. */
        const signalDuringRequest = async (body: string[]) => {
            const dir = mkdtempSync(join(tmpdir(), 'burger-shutdown-'));
            dirs.push(dir);
            const fixture = join(dir, 'app.ts');
            writeFileSync(fixture, childSource(body.join('\n')));
            const port = await freePort();
            const child = Bun.spawn([process.execPath, fixture], {
                env: { ...process.env, PORT: String(port) },
                stdout: 'pipe',
                stderr: 'pipe',
            });
            await waitForReady(`http://127.0.0.1:${port}`);
            const slow = fetch(`http://127.0.0.1:${port}/api/slow`).then(
                (res) => res.text(),
                () => 'cut off'
            );
            await Bun.sleep(100);
            process.kill(child.pid, 'SIGTERM');
            const [text, code, output] = await Promise.all([
                slow,
                child.exited,
                new Response(child.stdout).text(),
            ]);
            return { text, code, output };
        };
        const app = (options: string, ms: number) => [
            `const app = new Burger({ ${options} apiRoutes: [`,
            "    { path: '/api/fast', handlers: { GET: () => new Response('ready') } },",
            `    { path: '/api/slow', handlers: { GET: async () => { await Bun.sleep(${ms}); return new Response('complete'); } } },`,
            '] });',
        ];

        it("leaves a program's own SIGTERM handler in charge", async () => {
            // Upgrading must not exit while this handler still saves data.
            const result = await signalDuringRequest([
                ...app('', 200),
                "process.on('SIGTERM', async () => {",
                '    await Bun.sleep(600);',
                "    console.log('saved');",
                '    process.exit(7);',
                '});',
                'await app.serve(Number(process.env.PORT));',
            ]);
            expect(result.text).toBe('complete');
            expect(result.output).toContain('saved');
            expect(result.code).toBe(7);
        });

        it('cleans up services after a timeout too, and exits 1', async () => {
            const result = await signalDuringRequest([
                ...app('shutdown: { timeout: 0.2 },', 5000),
                "app.provide('db', 1, { onStop: () => console.log('closed') });",
                'await app.serve(Number(process.env.PORT));',
            ]);
            expect(result.text).toBe('cut off');
            expect(result.output).toContain('closed');
            expect(result.code).toBe(1);
        });

        it('stops every app in the program before exiting', async () => {
            const result = await signalDuringRequest([
                "const other = new Burger({ apiRoutes: [{ path: '/', handlers: { GET: () => new Response('') } }] });",
                "other.provide('b', 1, { onStop: () => console.log('other closed') });",
                'await other.serve(0);',
                ...app('', 300),
                'await app.serve(Number(process.env.PORT));',
            ]);
            expect(result.text).toBe('complete');
            expect(result.output).toContain('other closed');
            expect(result.code).toBe(0);
        });

        it('a second signal exits at once', async () => {
            const dir = mkdtempSync(join(tmpdir(), 'burger-shutdown-'));
            dirs.push(dir);
            const fixture = join(dir, 'app.ts');
            writeFileSync(
                fixture,
                childSource(
                    [
                        'const app = new Burger({',
                        '    shutdown: { delay: 5, timeout: 5 },',
                        '    apiRoutes: [',
                        "        { path: '/api/fast', handlers: { GET: () => new Response('ready') } },",
                        '    ],',
                        '});',
                        'await app.serve(Number(process.env.PORT));',
                    ].join('\n')
                )
            );
            const port = await freePort();
            const child = Bun.spawn([process.execPath, fixture], {
                env: { ...process.env, PORT: String(port) },
                stdout: 'pipe',
                stderr: 'pipe',
            });
            try {
                const base = `http://127.0.0.1:${port}`;
                await waitForReady(base);

                const started = Date.now();
                process.kill(child.pid, 'SIGTERM');
                await Bun.sleep(80);
                process.kill(child.pid, 'SIGTERM');

                expect(await child.exited).not.toBe(0);
                expect(Date.now() - started).toBeLessThan(1500);
            } finally {
                try {
                    child.kill('SIGKILL');
                } catch {
                    // Already exited.
                }
            }
        });
    }
);
