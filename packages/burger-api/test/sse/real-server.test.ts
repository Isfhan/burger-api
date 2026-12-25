/**
 * `burger-api/sse` over a real Bun server: streaming works and disconnecting
 * cleans up the source on the server.
 */
import { describe, it, expect, afterEach } from 'bun:test';
import { Burger } from '../../src/index';
import { sse } from '../../src/sse/index';
import type { BurgerContext } from '../../src/context/context';
import type { RouteDefinition } from '../../src/types/index';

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

async function waitFor(
    predicate: () => boolean,
    label: string,
    timeoutMs = 1500
): Promise<void> {
    const start = Date.now();
    while (!predicate()) {
        if (Date.now() - start > timeoutMs) {
            throw new Error(`Timed out waiting for ${label}`);
        }
        await Bun.sleep(10);
    }
}

async function readUntil(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    needle: string,
    timeoutMs = 1500
): Promise<string> {
    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes(needle)) {
        const { value, done } = await withTimeoutPromise(
            reader.read(),
            timeoutMs,
            needle
        );
        if (done) break;
        if (value) text += decoder.decode(value, { stream: true });
    }
    return text;
}

describe('sse over a real Bun server', () => {
    let app: Burger | null = null;

    afterEach(() => {
        app?.getServer()?.stop();
        app = null;
    });

    async function start(routes: RouteDefinition[]): Promise<string> {
        app = new Burger({ apiRoutes: routes });
        const port = await app.serve(0, () => {});
        return `http://localhost:${port}`;
    }

    it('streams events and headers to a real client', async () => {
        const base = await start([
            {
                path: '/events',
                handlers: {
                    GET: (ctx: BurgerContext) =>
                        sse(ctx, async function* () {
                            yield 'one';
                            yield { two: 2 };
                        }),
                },
            },
        ]);

        const res = await fetch(`${base}/events`);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('text/event-stream');
        expect(res.headers.get('cache-control')).toBe(
            'no-cache, no-transform'
        );
        expect(res.headers.get('x-accel-buffering')).toBe('no');
        expect(await res.text()).toBe(
            'data: one\n\ndata: {"two":2}\n\n'
        );
    });

    it('cleans up an iterable when the client cancels the body', async () => {
        let returned = false;
        const iterable: AsyncIterable<string> = {
            [Symbol.asyncIterator]() {
                let i = 0;
                return {
                    async next() {
                        if (i > 0) {
                            await new Promise<void>(() => {});
                        }
                        return { value: `chunk-${i++}`, done: false };
                    },
                    async return() {
                        returned = true;
                        return { value: undefined, done: true };
                    },
                };
            },
        };
        const base = await start([
            {
                path: '/events',
                handlers: {
                    GET: (ctx: BurgerContext) => sse(ctx, iterable),
                },
            },
            {
                path: '/health',
                handlers: { GET: () => Response.json({ ok: true }) },
            },
        ]);

        const res = await fetch(`${base}/events`);
        const reader = res.body!.getReader();
        const first = await readUntil(reader, 'chunk-0');
        expect(first).toContain('data: chunk-0');
        await reader.cancel();
        await waitFor(() => returned, 'iterator return()');
        expect(returned).toBe(true);

        const health = await fetch(`${base}/health`);
        expect(health.status).toBe(200);
        expect(await health.json()).toEqual({ ok: true });
    });

    it('aborts stream.signal when the client aborts the fetch request', async () => {
        let aborted = false;
        let finished = false;
        const base = await start([
            {
                path: '/events',
                handlers: {
                    GET: (ctx: BurgerContext) =>
                        sse(ctx, async (stream) => {
                            try {
                                await stream.send({ data: 'first' });
                                await new Promise<void>((resolve) => {
                                    if (stream.signal.aborted) {
                                        resolve();
                                        return;
                                    }
                                    stream.signal.addEventListener(
                                        'abort',
                                        () => {
                                            aborted = true;
                                            resolve();
                                        },
                                        { once: true }
                                    );
                                });
                            } finally {
                                finished = true;
                            }
                        }),
                },
            },
        ]);

        const abort = new AbortController();
        const res = await fetch(`${base}/events`, {
            signal: abort.signal,
        });
        const reader = res.body!.getReader();
        const first = await readUntil(reader, 'first');
        expect(first).toContain('data: first');
        abort.abort();
        await withTimeoutPromise(
            waitFor(() => aborted, 'stream.signal abort'),
            1500,
            'stream.signal abort'
        );
        await waitFor(() => finished, 'source finish');
        expect(aborted).toBe(true);
        expect(finished).toBe(true);
    });

    // Bun closes a connection after 10 quiet seconds, so this test has to wait
    // longer than that.
    it('keeps a quiet stream open with the default heartbeat', async () => {
        const base = await start([
            {
                path: '/quiet',
                handlers: {
                    GET: (ctx: BurgerContext) =>
                        sse(ctx, async function* () {
                            yield 'first';
                            await Bun.sleep(14_000);
                            yield 'late';
                        }),
                },
            },
        ]);
        const text = await (await fetch(`${base}/quiet`)).text();
        expect(text).toContain('data: first');
        expect(text).toEndWith('data: late\n\n');
    }, 25_000);
});
