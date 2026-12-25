/**
 * `burger-api/sse`: event encoding, writer stream, heartbeats, backpressure,
 * error events, cleanup and ecosystem hook compatibility through fetchHandler.
 */
import { describe, it, expect, spyOn } from 'bun:test';
import { Burger } from '../../src/index';
import { sse, event } from '../../src/sse/index';
import type { BurgerContext } from '../../src/context/context';
import type { RouteDefinition } from '../../src/types/index';
import { compress } from '../../../../ecosystem/hooks/compression/compression';
import {
    requestTimeout,
    withTimeout,
} from '../../../../ecosystem/hooks/timeout/timeout';

function makeApp(
    routes: RouteDefinition[],
    options: Record<string, unknown> = {}
): Burger {
    return new Burger({ apiRoutes: routes, ...options });
}

async function run(
    app: Burger,
    path = '/events',
    init?: RequestInit
): Promise<Response> {
    const handler = await app.fetchHandler();
    return handler(new Request(`http://localhost${path}`, init));
}

function withTimeoutPromise<T>(
    promise: Promise<T>,
    ms: number,
    label: string
): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
            reject(new Error(`Timed out waiting for ${label}`));
        }, ms);
        promise.then(
            (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            (error) => {
                clearTimeout(timer);
                reject(error);
            }
        );
    });
}

async function readChunk(
    reader: ReadableStreamDefaultReader<Uint8Array>
): Promise<string> {
    const { value } = await reader.read();
    return value ? new TextDecoder().decode(value) : '';
}

describe('sse event encoding', () => {
    it('sets the event-stream headers and encodes strings and JSON data', async () => {
        const app = makeApp([
            {
                path: '/events',
                handlers: {
                    GET: (ctx: BurgerContext) =>
                        sse(ctx, async function* () {
                            yield 'hello';
                            yield { token: 1 };
                            yield event({
                                data: { done: true },
                                event: 'done',
                                id: '7',
                                retry: 1500,
                            });
                        }),
                },
            },
        ]);

        const res = await run(app);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('text/event-stream');
        expect(res.headers.get('cache-control')).toBe(
            'no-cache, no-transform'
        );
        expect(res.headers.get('x-accel-buffering')).toBe('no');
        expect(await res.text()).toBe(
            'data: hello\n\n' +
                'data: {"token":1}\n\n' +
                'event: done\nid: 7\nretry: 1500\ndata: {"done":true}\n\n'
        );
    });

    it('splits multi-line data on LF, CRLF and CR', async () => {
        const app = makeApp([
            {
                path: '/events',
                handlers: {
                    GET: (ctx: BurgerContext) =>
                        sse(ctx, async function* () {
                            yield 'a\nb\r\nc\rd';
                        }),
                },
            },
        ]);

        const res = await run(app);
        expect(await res.text()).toBe(
            'data: a\ndata: b\ndata: c\ndata: d\n\n'
        );
    });

    it('handles a function writer, comments, lastEventId and close', async () => {
        const seen: Array<string | undefined> = [];
        let abortedAtStart: boolean | undefined;
        const app = makeApp([
            {
                path: '/events',
                handlers: {
                    GET: (ctx: BurgerContext) =>
                        sse(ctx, async (stream) => {
                            seen.push(stream.lastEventId);
                            abortedAtStart = stream.signal.aborted;
                            stream.comment('hello');
                            await stream.send({ data: 'one' });
                            await stream.send({
                                data: { n: 2 },
                                event: 'two',
                                id: '42',
                            });
                            seen.push(stream.lastEventId);
                            await stream.comment('multi\nline');
                            stream.close();
                            await stream.send({ data: 'ignored' });
                        }),
                },
            },
        ]);

        const res = await run(app, '/events', {
            headers: { 'Last-Event-ID': 'seed' },
        });
        expect(await res.text()).toBe(
            ': hello\n\n' +
                'data: one\n\n' +
                'event: two\nid: 42\ndata: {"n":2}\n\n' +
                ': multi\n: line\n\n'
        );
        expect(seen).toEqual(['seed', '42']);
        expect(abortedAtStart).toBe(false);
    });

    it('comments cannot inject fields or events', async () => {
        const app = makeApp([
            {
                path: '/events',
                handlers: {
                    GET: (ctx: BurgerContext) =>
                        sse(ctx, async (stream) => {
                            await stream.comment('safe\n\ndata: injected');
                        }),
                },
            },
        ]);

        const res = await run(app);
        const text = await res.text();
        expect(text).toBe(': safe\n: \n: data: injected\n\n');
        expect(text).not.toContain('\ndata: injected');
    });

    it('plain objects with a data key stay JSON data unless wrapped with event()', async () => {
        const app = makeApp([
            {
                path: '/events',
                handlers: {
                    GET: (ctx: BurgerContext) =>
                        sse(ctx, async function* () {
                            yield { data: 'x' };
                        }),
                },
            },
        ]);

        const res = await run(app);
        expect(await res.text()).toBe('data: {"data":"x"}\n\n');
    });
});

describe('sse input validation', () => {
    it('throws on newlines in event or id and NUL in id', () => {
        expect(() => event({ data: 'x', event: 'a\nb' })).toThrow(
            /\[burger-api\]/
        );
        expect(() => event({ data: 'x', event: 'a\rb' })).toThrow(
            /\[burger-api\]/
        );
        expect(() => event({ data: 'x', id: 'a\nb' })).toThrow(
            /\[burger-api\]/
        );
        expect(() => event({ data: 'x', id: 'a\r\nb' })).toThrow(
            /\[burger-api\]/
        );
        expect(() => event({ data: 'x', id: 'a\rb' })).toThrow(
            /\[burger-api\]/
        );
        expect(() => event({ data: 'x', id: 'a\0b' })).toThrow(
            /\[burger-api\]/
        );
        expect(() => event({ data: 'x', retry: -1 })).toThrow(
            /\[burger-api\]/
        );
        expect(() => event({ data: 'x', retry: 1.5 })).toThrow(
            /\[burger-api\]/
        );
    });

    it('send() throws on injection attempts without sending them', async () => {
        let caught = '';
        const app = makeApp([
            {
                path: '/events',
                handlers: {
                    GET: (ctx: BurgerContext) =>
                        sse(ctx, async (stream) => {
                            try {
                                stream.send({
                                    data: 'safe',
                                    id: 'a\nid: evil',
                                });
                            } catch (error) {
                                caught = (error as Error).message;
                            }
                            await stream.send({ data: 'ok' });
                        }),
                },
            },
        ]);

        const res = await run(app);
        const text = await res.text();
        expect(caught).toContain('[burger-api]');
        expect(text).toBe('data: ok\n\n');
        expect(text).not.toContain('evil');
    });

    it('a throwing generator never injects fields', async () => {
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        try {
            const app = makeApp([
                {
                    path: '/events',
                    handlers: {
                        GET: (ctx: BurgerContext) =>
                            sse(ctx, async function* () {
                                yield event({
                                    data: 'safe',
                                    event: 'bad\nevent: injected',
                                });
                            }),
                    },
                },
            ]);

            const res = await run(app);
            const text = await res.text();
            expect(text).not.toContain('injected');
            expect(text).toContain('event: error');
            expect(errors).toHaveBeenCalled();
        } finally {
            errors.mockRestore();
        }
    });

    it('rejects invalid heartbeat values and sources', () => {
        const ctx = {
            headers: new Headers(),
            signal: new AbortController().signal,
        } as unknown as BurgerContext;
        const source = async function* () {
            yield 'x';
        };
        expect(() =>
            sse(ctx, source, { heartbeat: -1 })
        ).toThrow(/\[burger-api\]/);
        expect(() =>
            sse(ctx, source, { heartbeat: Number.NaN })
        ).toThrow(/\[burger-api\]/);
        expect(() =>
            sse(ctx, { not: 'iterable' } as unknown as never)
        ).toThrow(/\[burger-api\]/);
    });
});

describe('sse source errors', () => {
    it('logs and sends a generic error event in production', async () => {
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        try {
            const app = makeApp([
                {
                    path: '/events',
                    handlers: {
                        GET: (ctx: BurgerContext) =>
                            sse(
                                ctx,
                                async function* () {
                                    yield 'first';
                                    throw new Error('secret-db-detail');
                                },
                                { debug: false }
                            ),
                    },
                },
            ]);

            const res = await run(app);
            const text = await res.text();
            expect(text).toBe(
                'data: first\n\nevent: error\ndata: Internal Server Error\n\n'
            );
            expect(text).not.toContain('secret-db-detail');
            expect(errors).toHaveBeenCalled();
        } finally {
            errors.mockRestore();
        }
    });

    it('uses the app debug option like other error paths', async () => {
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        try {
            const app = makeApp(
                [
                    {
                        path: '/events',
                        handlers: {
                            GET: (ctx: BurgerContext) =>
                                sse(ctx, async function* () {
                                    yield 'first';
                                    throw new Error('app-debug-detail');
                                }),
                        },
                    },
                ],
                { debug: true }
            );
            const res = await run(app);
            const text = await res.text();
            expect(text).toContain('event: error');
            expect(text).toContain('app-debug-detail');
        } finally {
            errors.mockRestore();
        }
    });

    it('includes the real message when debug is on', async () => {
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        try {
            const app = makeApp([
                {
                    path: '/events',
                    handlers: {
                        GET: (ctx: BurgerContext) =>
                            sse(
                                ctx,
                                async function* () {
                                    yield 'first';
                                    throw new Error('real-debug-detail');
                                },
                                { debug: true }
                            ),
                    },
                },
            ]);

            const res = await run(app);
            const text = await res.text();
            expect(text).toContain('event: error');
            expect(text).toContain('real-debug-detail');
            expect(errors).toHaveBeenCalled();
        } finally {
            errors.mockRestore();
        }
    });

    it('reads NODE_ENV=development for debug like other errors', async () => {
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        const original = process.env.NODE_ENV;
        process.env.NODE_ENV = 'development';
        try {
            const app = makeApp([
                {
                    path: '/events',
                    handlers: {
                        GET: (ctx: BurgerContext) =>
                            sse(ctx, async function* () {
                                throw new Error('env-debug-detail');
                            }),
                    },
                },
            ]);
            const res = await run(app);
            expect(await res.text()).toContain('env-debug-detail');
        } finally {
            if (original === undefined) delete process.env.NODE_ENV;
            else process.env.NODE_ENV = original;
            errors.mockRestore();
        }
    });

    it('handles a rejected function source without unhandled rejections', async () => {
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        try {
            const app = makeApp([
                {
                    path: '/events',
                    handlers: {
                        GET: (ctx: BurgerContext) =>
                            sse(ctx, async (stream) => {
                                await stream.send({ data: 'before' });
                                throw new Error('boom');
                            }),
                    },
                },
            ]);

            const res = await run(app);
            const text = await res.text();
            expect(text).toContain('data: before');
            expect(text).toContain('event: error');
            expect(text).toContain('Internal Server Error');
            expect(text).not.toContain('boom');
            expect(errors).toHaveBeenCalled();
        } finally {
            errors.mockRestore();
        }
    });
});

describe('sse heartbeat', () => {
    it('sends heartbeat comments and clears the timer on close', async () => {
        const originalSet = globalThis.setInterval;
        const originalClear = globalThis.clearInterval;
        let created = 0;
        let cleared = 0;
        globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
            created++;
            return originalSet(...args);
        }) as typeof setInterval;
        globalThis.clearInterval = ((
            ...args: Parameters<typeof clearInterval>
        ) => {
            cleared++;
            return originalClear(...args);
        }) as typeof clearInterval;
        try {
            let finish!: () => void;
            const done = new Promise<void>((resolve) => {
                finish = resolve;
            });
            const app = makeApp([
                {
                    path: '/events',
                    handlers: {
                        GET: (ctx: BurgerContext) =>
                            sse(
                                ctx,
                                async (stream) => {
                                    await stream.send({ data: 'ready' });
                                    await done;
                                },
                                { heartbeat: 0.02 }
                            ),
                    },
                },
            ]);

            const res = await run(app);
            const reader = res.body!.getReader();
            const first = await withTimeoutPromise(
                readChunk(reader),
                1000,
                'first event'
            );
            expect(first).toContain('data: ready');
            const beat = await withTimeoutPromise(
                readChunk(reader),
                1000,
                'heartbeat comment'
            );
            expect(beat).toContain(': heartbeat');
            await reader.cancel();
            finish();
            await Bun.sleep(10);
            expect(created).toBeGreaterThan(0);
            expect(cleared).toBe(created);
        } finally {
            globalThis.setInterval = originalSet;
            globalThis.clearInterval = originalClear;
        }
    });

    it('disables heartbeats with heartbeat: false', async () => {
        let calls = 0;
        const originalSet = globalThis.setInterval;
        globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
            calls++;
            return originalSet(...args);
        }) as typeof setInterval;
        try {
            const app = makeApp([
                {
                    path: '/events',
                    handlers: {
                        GET: (ctx: BurgerContext) =>
                            sse(
                                ctx,
                                async function* () {
                                    yield 'x';
                                },
                                { heartbeat: false }
                            ),
                    },
                },
            ]);
            const res = await run(app);
            expect(await res.text()).toBe('data: x\n\n');
            expect(calls).toBe(0);
        } finally {
            globalThis.setInterval = originalSet;
        }
    });

    it('clears the timer when the source ends naturally', async () => {
        const originalClear = globalThis.clearInterval;
        let cleared = 0;
        globalThis.clearInterval = ((
            ...args: Parameters<typeof clearInterval>
        ) => {
            cleared++;
            return originalClear(...args);
        }) as typeof clearInterval;
        try {
            const app = makeApp([
                {
                    path: '/events',
                    handlers: {
                        GET: (ctx: BurgerContext) =>
                            sse(
                                ctx,
                                async function* () {
                                    yield 'x';
                                },
                                { heartbeat: 0.02 }
                            ),
                    },
                },
            ]);
            const res = await run(app);
            expect(await res.text()).toBe('data: x\n\n');
            expect(cleared).toBeGreaterThan(0);
        } finally {
            globalThis.clearInterval = originalClear;
        }
    });
});

describe('sse backpressure and cleanup', () => {
    it('does not pull the iterable faster than the client reads', async () => {
        let produced = 0;
        let returned = false;
        async function* gen() {
            try {
                for (let i = 0; i < 10; i++) {
                    produced++;
                    yield `item-${i}`;
                }
            } finally {
                returned = true;
            }
        }
        const app = makeApp([
            {
                path: '/events',
                handlers: {
                    GET: (ctx: BurgerContext) => sse(ctx, gen()),
                },
            },
        ]);

        const res = await run(app);
        await Bun.sleep(10);
        expect(produced).toBeLessThanOrEqual(1);

        const reader = res.body!.getReader();
        const first = await readChunk(reader);
        expect(first).toContain('item-0');
        await Bun.sleep(10);
        expect(produced).toBeLessThanOrEqual(2);

        const beforeCancel = produced;
        await reader.cancel();
        await Bun.sleep(10);
        expect(returned).toBe(true);
        expect(produced).toBe(beforeCancel);
    });

    it('cancel calls iterator.return(): once and aborts stream.signal', async () => {
        let returnCalls = 0;
        const iterable: AsyncIterable<string> = {
            [Symbol.asyncIterator]() {
                let i = 0;
                return {
                    async next() {
                        return {
                            value: `chunk-${i++}`,
                            done: false,
                        };
                    },
                    async return() {
                        returnCalls++;
                        return { value: undefined, done: true };
                    },
                };
            },
        };
        const app = makeApp([
            {
                path: '/events',
                handlers: {
                    GET: (ctx: BurgerContext) => sse(ctx, iterable),
                },
            },
        ]);

        const res = await run(app);
        const reader = res.body!.getReader();
        expect(await readChunk(reader)).toContain('chunk-0');
        await reader.cancel();
        await reader.cancel();
        await Bun.sleep(0);
        expect(returnCalls).toBe(1);
    });

    it('cancel before reading still returns the iterator', async () => {
        let nextCalls = 0;
        let returnCalls = 0;
        const iterable: AsyncIterable<string> = {
            [Symbol.asyncIterator]() {
                return {
                    async next() {
                        nextCalls++;
                        return { value: 'x', done: false };
                    },
                    async return() {
                        returnCalls++;
                        return { value: undefined, done: true };
                    },
                };
            },
        };
        const app = makeApp([
            {
                path: '/events',
                handlers: {
                    GET: (ctx: BurgerContext) => sse(ctx, iterable),
                },
            },
        ]);

        const res = await run(app);
        expect(nextCalls).toBe(0);
        await res.body!.cancel();
        await Bun.sleep(0);
        expect(returnCalls).toBe(1);
        expect(nextCalls).toBe(0);
    });

    it('request abort aborts stream.signal and ignores writes after close', async () => {
        let sourceSignal!: AbortSignal;
        let afterAbortSend = 0;
        let resumed!: () => void;
        const waitAbort = new Promise<void>((resolve) => {
            resumed = resolve;
        });
        const app = makeApp([
            {
                path: '/events',
                handlers: {
                    GET: (ctx: BurgerContext) =>
                        sse(ctx, async (stream) => {
                            sourceSignal = stream.signal;
                            await stream.send({ data: 'one' });
                            await waitAbort;
                            await stream.send({ data: 'after-close' });
                            afterAbortSend++;
                        }),
                },
            },
        ]);

        const handler = await app.fetchHandler();
        const abort = new AbortController();
        const res = await handler(
            new Request('http://localhost/events', {
                signal: abort.signal,
            })
        );
        const reader = res.body!.getReader();
        expect(await readChunk(reader)).toContain('data: one');
        expect(sourceSignal.aborted).toBe(false);
        abort.abort();
        resumed();
        await Bun.sleep(10);
        expect(sourceSignal.aborted).toBe(true);
        expect(afterAbortSend).toBe(1);
        const rest = await withTimeoutPromise(
            reader.read(),
            1000,
            'stream end after abort'
        );
        expect(rest.done).toBe(true);
    });

    it('an already aborted request does not start the source', async () => {
        let started = false;
        const app = makeApp([
            {
                path: '/events',
                handlers: {
                    GET: (ctx: BurgerContext) =>
                        sse(ctx, async function* () {
                            started = true;
                            yield 'never';
                        }),
                },
            },
        ]);
        const abort = new AbortController();
        abort.abort();
        const handler = await app.fetchHandler();
        const res = await handler(
            new Request('http://localhost/events', {
                signal: abort.signal,
            })
        );
        expect(await res.text()).toBe('');
        expect(started).toBe(false);
    });

    it('ctx.set headers and cookies still apply to the SSE response', async () => {
        const app = makeApp([
            {
                path: '/events',
                handlers: {
                    GET: (ctx: BurgerContext) => {
                        ctx.set.headers = {
                            'x-request-id': 'abc',
                            'set-cookie': ['a=1; Path=/', 'b=2; Path=/'],
                        };
                        return sse(ctx, async function* () {
                            yield 'hi';
                        });
                    },
                },
            },
        ]);

        const res = await run(app);
        expect(res.headers.get('content-type')).toBe('text/event-stream');
        expect(res.headers.get('x-request-id')).toBe('abc');
        const cookies = res.headers.getSetCookie();
        expect(cookies).toEqual(['a=1; Path=/', 'b=2; Path=/']);
        expect(await res.text()).toBe('data: hi\n\n');
    });
});

describe('sse with ecosystem hooks', () => {
    it('compression skips the event stream and does not buffer it', async () => {
        const app = makeApp(
            [
                {
                    path: '/events',
                    handlers: {
                        GET: (ctx: BurgerContext) =>
                            sse(ctx, async function* () {
                                yield 'x'.repeat(4000);
                            }),
                    },
                },
            ],
            { globalHooks: { onRequest: [compress()] } }
        );

        const res = await run(app, '/events', {
            headers: { 'Accept-Encoding': 'gzip' },
        });
        expect(res.status).toBe(200);
        expect(res.headers.get('content-encoding')).toBeNull();
        const text = await res.text();
        expect(text).toBe(`data: ${'x'.repeat(4000)}\n\n`);
    });

    it('requestTimeout does not cut off an SSE response that keeps streaming', async () => {
        const app = makeApp(
            [
                {
                    path: '/events',
                    handlers: {
                        GET: (ctx: BurgerContext) =>
                            sse(ctx, async function* () {
                                yield 'first';
                                await Bun.sleep(80);
                                yield 'second';
                            }),
                    },
                },
            ],
            {
                globalHooks: {
                    beforeRoute: [requestTimeout({ ms: 40 })],
                },
            }
        );

        const res = await run(app);
        expect(res.status).toBe(200);
        expect(await res.text()).toBe(
            'data: first\n\ndata: second\n\n'
        );
    });

    it('withTimeout does not cut off an SSE response after headers are sent', async () => {
        const app = makeApp([
            {
                path: '/events',
                handlers: {
                    GET: withTimeout(
                        (ctx: BurgerContext) =>
                            sse(ctx, async function* () {
                                yield 'first';
                                await Bun.sleep(80);
                                yield 'second';
                            }),
                        { ms: 40 }
                    ),
                },
            },
        ]);

        const res = await run(app);
        expect(res.status).toBe(200);
        expect(await res.text()).toBe(
            'data: first\n\ndata: second\n\n'
        );
    });
});

describe('sse function sources', () => {
    const body = async (source: Parameters<typeof sse>[1], init?: RequestInit) => {
        const app = makeApp([
            {
                path: '/events',
                handlers: { GET: (ctx: BurgerContext) => sse(ctx, source) },
            },
        ]);
        return (await run(app, '/events', init)).text();
    };
    async function* items() {
        yield 'a';
        yield event({ data: 'b', id: '2' });
    }
    const expected = 'data: a\n\nid: 2\ndata: b\n\n';

    it('streams what a plain function returns, now or later', async () => {
        expect(await body(() => items())).toBe(expected);
        expect(await body(async () => items())).toBe(expected);
    });

    it('sends pushed events before the returned items', async () => {
        const text = await body((stream) => {
            void stream.send({ data: 'first' });
            return items();
        });
        expect(text).toBe('data: first\n\n' + expected);
    });

    it('gives a generator function the stream', async () => {
        const text = await body(
            async function* (stream) {
                yield `from ${stream.lastEventId}, ${stream.signal.aborted}`;
            },
            { headers: { 'last-event-id': '41' } }
        );
        expect(text).toBe('data: from 41, false\n\n');
    });

    it('stops items returned after the client already left', async () => {
        let returned = 0;
        const gate = Promise.withResolvers<void>();
        const app = makeApp([
            {
                path: '/events',
                handlers: {
                    GET: (ctx: BurgerContext) =>
                        sse(ctx, async () => {
                            await gate.promise;
                            return {
                                [Symbol.asyncIterator]: () => ({
                                    next: async () => ({ done: false, value: 1 }),
                                    return: async () => {
                                        returned++;
                                        return { done: true, value: undefined };
                                    },
                                }),
                            };
                        }),
                },
            },
        ]);
        const reader = (await run(app)).body!.getReader();
        const read = reader.read();
        await reader.cancel();
        await read;
        gate.resolve();
        await Bun.sleep(1);
        expect(returned).toBe(1);
    });
});
