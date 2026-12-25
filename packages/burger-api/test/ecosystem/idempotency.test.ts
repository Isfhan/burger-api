/**
 * Idempotency plugin: replay, conflicts, concurrent claims, error release,
 * caller scoping, key and body limits, streaming pass-through, and bounded
 * expiring memory store.
 */
import { describe, it, expect, spyOn } from 'bun:test';
import { Burger } from '../../src/index';
import type { ErrorHook } from '../../src/index';
import {
    idempotency,
    MemoryIdempotencyStore,
    type IdempotencyOptions,
    type IdempotencyStoredResponse,
    type IdempotencyStore,
} from '../../../../ecosystem/plugins/idempotency/idempotency';
import type { Plugin } from '../../src/plugin/types';

type Run = (path: string, init?: RequestInit) => Promise<Response>;

interface RouteSpec {
    path: string;
    handlers: Record<string, (ctx: import('../../src/index').BurgerContext) => Response | Promise<Response>>;
}

async function makeApp(
    options: IdempotencyOptions,
    routes: RouteSpec[] = [
        {
            path: '/api/items',
            handlers: {
                POST: () => Response.json({ ok: true }),
                PATCH: () => Response.json({ ok: true }),
                GET: () => Response.json({ ok: true }),
            },
        },
    ],
    extra?: { onError?: ErrorHook; plugin?: Plugin }
): Promise<Run> {
    const burger = new Burger({
        globalHooks: extra?.onError ? { onError: extra.onError } : {},
        apiRoutes: routes,
    });
    if (extra?.plugin) burger.usePlugin(extra.plugin);
    burger.usePlugin(idempotency(options));
    const fetch = await burger.fetchHandler();
    return (path, init) => fetch(new Request(`http://localhost${path}`, init));
}

async function call(
    run: Run,
    path: string,
    key: string | null,
    options: {
        method?: string;
        body?: string;
        headers?: Record<string, string>;
    } = {}
): Promise<Response> {
    const method = options.method ?? 'POST';
    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        // Something that identifies the caller, unless the test brings its own.
        ...(options.headers ?? { Authorization: 'Bearer test' }),
    };
    if (key !== null) headers['Idempotency-Key'] = key;
    return run(path, {
        method,
        headers,
        body: method === 'GET' ? undefined : (options.body ?? '{"value":1}'),
    });
}

describe('idempotency', () => {
    it('replays saved status, headers and body, and never saves Set-Cookie', async () => {
        let calls = 0;
        const run = await makeApp({}, [
            {
                path: '/api/items',
                handlers: {
                    POST: () => {
                        calls++;
                        return Response.json(
                            { calls, ok: true },
                            {
                                status: 201,
                                headers: {
                                    'X-Custom': 'saved',
                                    'Set-Cookie': 'session=secret; Path=/',
                                },
                            }
                        );
                    },
                },
            },
        ]);

        const first = await call(run, '/api/items', 'key-1', {
            body: '{"value":1}',
        });
        expect(first.status).toBe(201);
        expect(first.headers.get('X-Custom')).toBe('saved');
        expect(first.headers.get('Set-Cookie')).toContain('session=secret');
        expect(first.headers.get('Idempotency-Replayed')).toBeNull();
        const firstBody = await first.json();
        expect(firstBody).toEqual({ calls: 1, ok: true });

        const second = await call(run, '/api/items', 'key-1', {
            body: '{"value":1}',
        });
        expect(second.status).toBe(201);
        expect(second.headers.get('X-Custom')).toBe('saved');
        expect(second.headers.get('Set-Cookie')).toBeNull();
        expect(second.headers.get('Idempotency-Replayed')).toBe('true');
        expect(await second.json()).toEqual(firstBody);
        expect(calls).toBe(1);
    });

    it('saves 4xx handler responses and ctx.set mutations', async () => {
        let calls = 0;
        const run = await makeApp({}, [
            {
                path: '/api/items',
                handlers: {
                    POST: (ctx) => {
                        calls++;
                        ctx.set.status = 202;
                        (ctx.set.headers as Record<string, string[] | string>)[
                            'X-From-Set'
                        ] = 'yes';
                        return Response.json({ calls }, { status: 200 });
                    },
                },
            },
        ]);
        const first = await call(run, '/api/items', 'set-key');
        expect(first.status).toBe(202);
        expect(first.headers.get('X-From-Set')).toBe('yes');
        expect(await first.json()).toEqual({ calls: 1 });

        const second = await call(run, '/api/items', 'set-key');
        expect(second.status).toBe(202);
        expect(second.headers.get('X-From-Set')).toBe('yes');
        expect(second.headers.get('Idempotency-Replayed')).toBe('true');
        expect(await second.json()).toEqual({ calls: 1 });

        let missing = 0;
        const runMissing = await makeApp({}, [
            {
                path: '/api/items',
                handlers: {
                    POST: () => {
                        missing++;
                        return Response.json(
                            { error: 'not found' },
                            { status: 404 }
                        );
                    },
                },
            },
        ]);
        expect((await call(runMissing, '/api/items', '404-key')).status).toBe(404);
        const replay404 = await call(runMissing, '/api/items', '404-key');
        expect(replay404.status).toBe(404);
        expect(replay404.headers.get('Idempotency-Replayed')).toBe('true');
        expect(missing).toBe(1);
    });

    it('accepts a 255 character key and rejects bad keys with 400', async () => {
        const run = await makeApp({});
        const maxKey = 'a'.repeat(255);
        expect((await call(run, '/api/items', maxKey)).status).toBe(200);
        expect((await call(run, '/api/items', 'a'.repeat(256))).status).toBe(400);
        expect((await call(run, '/api/items', 'bad key')).status).toBe(400);
        expect((await call(run, '/api/items', 'café')).status).toBe(400);
        expect((await call(run, '/api/items', '')).status).toBe(400);
    });

    it('supports required keys, optional keys and method filtering', async () => {
        const optionalCalls = { count: 0 };
        const optional = await makeApp({}, [
            {
                path: '/api/items',
                handlers: {
                    POST: () => {
                        optionalCalls.count++;
                        return Response.json({ count: optionalCalls.count });
                    },
                },
            },
        ]);
        expect((await call(optional, '/api/items', null)).status).toBe(200);
        expect((await call(optional, '/api/items', null)).status).toBe(200);
        expect(optionalCalls.count).toBe(2);

        const required = await makeApp({ required: true });
        expect((await call(required, '/api/items', null)).status).toBe(400);

        const getIgnored = await makeApp({ methods: ['POST'], required: true }, [
            {
                path: '/api/items',
                handlers: { GET: () => Response.json({ ok: true }) },
            },
        ]);
        expect((await call(getIgnored, '/api/items', null, { method: 'GET' })).status).toBe(200);

        let puts = 0;
        const putOnly = await makeApp({ methods: ['put'] }, [
            {
                path: '/api/items',
                handlers: {
                    PUT: () => Response.json({ calls: ++puts }),
                },
            },
        ]);
        const putFirst = await call(putOnly, '/api/items', 'put-key', {
            method: 'PUT',
        });
        expect(await putFirst.json()).toEqual({ calls: 1 });
        const putSecond = await call(putOnly, '/api/items', 'put-key', {
            method: 'PUT',
        });
        expect(putSecond.headers.get('Idempotency-Replayed')).toBe('true');
        expect(await putSecond.json()).toEqual({ calls: 1 });
    });

    it('returns 422 when the same key is used with another method, path or body', async () => {
        let calls = 0;
        const run = await makeApp({}, [
            {
                path: '/api/a',
                handlers: {
                    POST: () => Response.json({ calls: ++calls }),
                    PATCH: () => Response.json({ calls: ++calls }),
                },
            },
            {
                path: '/api/b',
                handlers: { POST: () => Response.json({ calls: ++calls }) },
            },
        ]);

        expect((await call(run, '/api/a', 'k', { body: '{"x":1}' })).status).toBe(200);
        expect(
            (await call(run, '/api/a', 'k', { method: 'PATCH' })).status
        ).toBe(422);
        expect((await call(run, '/api/b', 'k')).status).toBe(422);
        expect(
            (await call(run, '/api/a', 'k', { body: '{"x":2}' })).status
        ).toBe(422);
        expect(
            (await call(run, '/api/a?other=1', 'k', {
                body: '{"x":1}',
            })).status
        ).toBe(422);
        expect(calls).toBe(1);
    });

    it('returns 409 with Retry-After while the first request is still running', async () => {
        let release!: () => void;
        let started!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const startedPromise = new Promise<void>((resolve) => {
            started = resolve;
        });
        let calls = 0;
        const run = await makeApp({}, [
            {
                path: '/api/items',
                handlers: {
                    POST: async () => {
                        calls++;
                        started();
                        await gate;
                        return Response.json({ calls });
                    },
                },
            },
        ]);

        const firstPromise = call(run, '/api/items', 'slow-key');
        await startedPromise;
        const second = await call(run, '/api/items', 'slow-key');
        expect(second.status).toBe(409);
        expect(second.headers.get('Retry-After')).toBeTruthy();

        release();
        const first = await firstPromise;
        expect(first.status).toBe(200);
        expect(await first.json()).toEqual({ calls: 1 });

        const third = await call(run, '/api/items', 'slow-key');
        expect(third.status).toBe(200);
        expect(third.headers.get('Idempotency-Replayed')).toBe('true');
        expect(await third.json()).toEqual({ calls: 1 });
        expect(calls).toBe(1);
    });

    it('does not save 5xx responses and releases the key', async () => {
        let calls = 0;
        const run = await makeApp({}, [
            {
                path: '/api/items',
                handlers: {
                    POST: () => {
                        calls++;
                        if (calls === 1) {
                            return new Response('boom', { status: 503 });
                        }
                        return Response.json({ calls });
                    },
                },
            },
        ]);
        const first = await call(run, '/api/items', 'retry-key');
        expect(first.status).toBe(503);
        const second = await call(run, '/api/items', 'retry-key');
        expect(second.status).toBe(200);
        expect(second.headers.get('Idempotency-Replayed')).toBeNull();
        expect(await second.json()).toEqual({ calls: 2 });
    });

    it('releases the key when the handler throws, even with a custom onError', async () => {
        let calls = 0;
        const run = await makeApp(
            {},
            [
                {
                    path: '/api/items',
                    handlers: {
                        POST: () => {
                            calls++;
                            if (calls === 1) {
                                throw new Error('database down');
                            }
                            return Response.json({ calls });
                        },
                    },
                },
            ],
            {
                onError: () => Response.json({ handled: true }, { status: 400 }),
            }
        );
        const first = await call(run, '/api/items', 'throw-key');
        expect(first.status).toBe(400);
        const second = await call(run, '/api/items', 'throw-key');
        expect(second.status).toBe(200);
        expect(second.headers.get('Idempotency-Replayed')).toBeNull();
        expect(await second.json()).toEqual({ calls: 2 });
    });

    it('keeps the scope when other user fields change, and separates API keys', async () => {
        let calls = 0;
        const routes = [
            {
                path: '/api/items',
                handlers: { POST: () => Response.json({ calls: ++calls }) },
            },
        ];
        let issuedAt = 0;
        const auth: Plugin = {
            name: 'auth',
            hooks: {
                transform: { user: () => ({ sub: 'u1', iat: ++issuedAt }) },
            },
        };
        const withUser = await makeApp({}, routes, { plugin: auth });
        await call(withUser, '/api/items', 'k');
        const again = await call(withUser, '/api/items', 'k');
        expect(again.headers.get('Idempotency-Replayed')).toBe('true');

        const withKeys = await makeApp({}, routes);
        const as = (key: string) =>
            call(withKeys, '/api/items', 'k', { headers: { 'X-API-Key': key } });
        await as('alice');
        expect((await as('bob')).headers.has('Idempotency-Replayed')).toBe(false);
        expect((await as('alice')).headers.has('Idempotency-Replayed')).toBe(true);
    });

    it('scopes keys to ctx.user when an auth plugin sets it', async () => {
        let calls = 0;
        const auth: Plugin = {
            name: 'test-auth',
            hooks: {
                transform: {
                    user: (ctx) => ({
                        id: ctx.headers.get('X-User'),
                    }),
                },
            },
        };
        const run = await makeApp(
            {},
            [
                {
                    path: '/api/items',
                    handlers: {
                        POST: (ctx) =>
                            Response.json({
                                calls: ++calls,
                                user: ctx.user?.id,
                            }),
                    },
                },
            ],
            { plugin: auth }
        );

        const alice = await call(run, '/api/items', 'same-key', {
            headers: { 'X-User': 'alice', Authorization: 'Bearer shared' },
        });
        expect(await alice.json()).toEqual({ calls: 1, user: 'alice' });

        const bob = await call(run, '/api/items', 'same-key', {
            headers: { 'X-User': 'bob', Authorization: 'Bearer shared' },
        });
        expect(bob.headers.get('Idempotency-Replayed')).toBeNull();
        expect(await bob.json()).toEqual({ calls: 2, user: 'bob' });

        const aliceAgain = await call(run, '/api/items', 'same-key', {
            headers: { 'X-User': 'alice', Authorization: 'Bearer shared' },
        });
        expect(aliceAgain.headers.get('Idempotency-Replayed')).toBe('true');
        expect(await aliceAgain.json()).toEqual({ calls: 1, user: 'alice' });
    });

    it('falls back to the Authorization header for the scope', async () => {
        let calls = 0;
        const run = await makeApp({}, [
            {
                path: '/api/items',
                handlers: { POST: () => Response.json({ calls: ++calls }) },
            },
        ]);
        const as = async (token: string) =>
            (
                await call(run, '/api/items', 'k', {
                    headers: { Authorization: `Bearer ${token}` },
                })
            ).json();
        expect(await as('A')).toEqual({ calls: 1 });
        expect(await as('B')).toEqual({ calls: 2 });
        expect(await as('A')).toEqual({ calls: 1 });
    });

    it('separates users who share an API key by their cookies', async () => {
        let calls = 0;
        const run = await makeApp({}, [
            {
                path: '/api/items',
                handlers: { POST: () => Response.json({ calls: ++calls }) },
            },
        ]);
        const as = async (session: string) =>
            (
                await call(run, '/api/items', 'k', {
                    headers: { 'X-API-Key': 'site', Cookie: `sid=${session}` },
                })
            ).json();
        expect(await as('alice')).toEqual({ calls: 1 });
        expect(await as('bob')).toEqual({ calls: 2 });
        expect(await as('alice')).toEqual({ calls: 1 });
    });

    it('saves nothing when callers cannot be told apart', async () => {
        const warn = spyOn(console, 'warn').mockImplementation(() => {});
        let calls = 0;
        const run = await makeApp({}, [
            {
                path: '/api/items',
                handlers: { POST: () => Response.json({ calls: ++calls }) },
            },
        ]);
        for (const expected of [1, 2, 3]) {
            const res = await call(run, '/api/items', 'same', {
                // Two visitors can have the same cookies.
                headers: { Cookie: 'theme=dark' },
            });
            expect(await res.json()).toEqual({ calls: expected });
        }
        expect(warn).toHaveBeenCalledTimes(1);
        warn.mockRestore();
    });

    it('supports a custom scope function', async () => {
        let calls = 0;
        const run = await makeApp(
            { scope: (ctx) => ctx.headers.get('X-Tenant') ?? 'global' },
            [
                {
                    path: '/api/items',
                    handlers: {
                        POST: () => Response.json({ calls: ++calls }),
                    },
                },
            ]
        );
        const a = await call(run, '/api/items', 'k', {
            headers: { 'X-Tenant': 'a' },
        });
        expect(await a.json()).toEqual({ calls: 1 });
        const b = await call(run, '/api/items', 'k', {
            headers: { 'X-Tenant': 'b' },
        });
        expect(b.headers.get('Idempotency-Replayed')).toBeNull();
        expect(await b.json()).toEqual({ calls: 2 });
    });

    it('passes through responses larger than maxBodySize and releases the key', async () => {
        let calls = 0;
        const run = await makeApp({ maxBodySize: 32 }, [
            {
                path: '/api/items',
                handlers: {
                    POST: () => {
                        calls++;
                        if (calls === 1) {
                            return new Response('x'.repeat(100), {
                                headers: { 'Content-Type': 'text/plain' },
                            });
                        }
                        return Response.json({ calls });
                    },
                },
            },
        ]);
        const first = await call(run, '/api/items', 'large-key');
        expect(await first.text()).toBe('x'.repeat(100));
        const second = await call(run, '/api/items', 'large-key');
        expect(second.headers.get('Idempotency-Replayed')).toBeNull();
        expect(await second.json()).toEqual({ calls: 2 });
    });

    it('does not save streaming responses and releases the key', async () => {
        let calls = 0;
        const run = await makeApp({ maxBodySize: 32 }, [
            {
                path: '/api/items',
                handlers: {
                    POST: () => {
                        calls++;
                        if (calls === 1) {
                            return new Response(
                                new ReadableStream({
                                    start(controller) {
                                        controller.enqueue(
                                            new TextEncoder().encode('x'.repeat(64))
                                        );
                                        controller.close();
                                    },
                                })
                            );
                        }
                        if (calls === 2) {
                            return new Response(
                                new ReadableStream({
                                    start(controller) {
                                        controller.enqueue(
                                            new TextEncoder().encode('data: hi\n\n')
                                        );
                                        controller.close();
                                    },
                                }),
                                { headers: { 'Content-Type': 'text/event-stream' } }
                            );
                        }
                        return Response.json({ calls });
                    },
                },
            },
        ]);
        const first = await call(run, '/api/items', 'stream-key');
        expect(await first.text()).toBe('x'.repeat(64));
        const second = await call(run, '/api/items', 'stream-key');
        expect(second.headers.get('Idempotency-Replayed')).toBeNull();
        expect(await second.text()).toBe('data: hi\n\n');
        const third = await call(run, '/api/items', 'stream-key');
        expect(third.headers.get('Idempotency-Replayed')).toBeNull();
        expect(await third.json()).toEqual({ calls: 3 });
    });

    it('calls the store with a stable fingerprint and uses complete/release', async () => {
        const begins: { key: string; fingerprint: string; ttl: number }[] = [];
        const releases: string[] = [];
        const inner = new MemoryIdempotencyStore();
        const spy: IdempotencyStore = {
            begin: async (key, fingerprint, ttl) => {
                begins.push({ key, fingerprint, ttl });
                return inner.begin(key, fingerprint, ttl);
            },
            complete: (key, claim, response, ttl) =>
                inner.complete(key, claim, response, ttl),
            release: async (key, claim) => {
                releases.push(key);
                await inner.release(key, claim);
            },
        };
        const run = await makeApp({ store: spy, ttl: 60 });
        const first = await call(run, '/api/items', 'spy-key');
        expect(first.status).toBe(200);
        const second = await call(run, '/api/items', 'spy-key');
        expect(second.headers.get('Idempotency-Replayed')).toBe('true');
        expect(begins).toHaveLength(2);
        expect(begins[0]!.fingerprint).toBe(begins[1]!.fingerprint);
        expect(begins[0]!.ttl).toBe(60);
        expect(begins[0]!.key).toBe(begins[1]!.key);

        const other = await call(run, '/api/items', 'spy-key', {
            body: '{"value":2}',
        });
        expect(other.status).toBe(422);
        expect(begins[2]!.fingerprint).not.toBe(begins[0]!.fingerprint);

        const broken = await makeApp(
            { store: spy },
            [
                {
                    path: '/api/items',
                    handlers: {
                        POST: () => new Response('fail', { status: 500 }),
                    },
                },
            ]
        );
        expect((await call(broken, '/api/items', 'release-key')).status).toBe(500);
        expect(releases.length).toBeGreaterThan(0);
    });

    it('validates startup configuration', () => {
        expect(() => idempotency({ ttl: 0 })).toThrow(/\[burger-api\]/);
        expect(() => idempotency({ maxBodySize: 0 })).toThrow(/\[burger-api\]/);
        expect(() => idempotency({ header: '' })).toThrow(/\[burger-api\]/);
        expect(() =>
            idempotency({ store: {} as unknown as IdempotencyStore })
        ).toThrow(/\[burger-api\]/);
        expect(() =>
            idempotency({ methods: [42 as unknown as string] })
        ).toThrow(/\[burger-api\]/);
    });
});

describe('MemoryIdempotencyStore', () => {
    it('bounds entries and evicts completed entries first', async () => {
        const store = new MemoryIdempotencyStore({ maxEntries: 2 });
        const response: IdempotencyStoredResponse = {
            status: 200,
            statusText: 'OK',
            headers: [],
            body: new Uint8Array(0),
        };

        const start = async (key: string): Promise<string> => {
            const result = await store.begin(key, `f${key}`, 60);
            if (result.state !== 'started') throw new Error(result.state);
            return result.claim;
        };
        await store.complete('a', await start('a'), response, 60);
        await store.complete('b', await start('b'), response, 60);
        // Any number of requests can run at the same time.
        const running = await Promise.all(['c', 'd', 'e', 'f'].map(start));
        expect((await store.begin('a', 'fa', 60)).state).toBe('replay');
        // Saving one more drops the oldest saved response, never a running one.
        await store.complete('c', running[0]!, response, 60);
        expect((await store.begin('b', 'fb', 60)).state).toBe('replay');
        expect((await store.begin('c', 'fc', 60)).state).toBe('replay');
        expect((await store.begin('d', 'fd', 60)).state).toBe('pending');
        await start('a');
    });

    it('expires entries, and an old claim cannot touch a new one', async () => {
        const store = new MemoryIdempotencyStore();
        const old = await store.begin('k', 'f1', 0.01);
        await new Promise((resolve) => setTimeout(resolve, 20));
        const current = await store.begin('k', 'f2', 60);
        if (old.state !== 'started' || current.state !== 'started') {
            throw new Error('expected both to start');
        }
        await store.release('k', old.claim);
        await store.complete('k', old.claim, {} as IdempotencyStoredResponse, 60);
        expect((await store.begin('k', 'f3', 60)).state).toBe('conflict');
        expect((await store.begin('k', 'f2', 60)).state).toBe('pending');
        await store.release('k', current.claim);
        expect((await store.begin('k', 'f2', 60)).state).toBe('started');
    });

    it('rejects invalid bounds', () => {
        expect(() => new MemoryIdempotencyStore({ maxEntries: 0 })).toThrow(
            /\[burger-api\]/
        );
        expect(() => new MemoryIdempotencyStore({ maxEntries: 1.5 })).toThrow(
            /\[burger-api\]/
        );
    });
});
