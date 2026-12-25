/**
 * Server-Timing hook: total header, named spans, sync/async timing,
 * sanitization, per-request state and error/404 coverage.
 */
import { describe, it, expect } from 'bun:test';
import { Burger } from '../../src/index';
import type {
    BurgerContext,
    HTTPMethod,
    Hook,
    RequestHandler,
} from '../../src/index';
import {
    serverTiming,
    startTime,
    endTime,
    timing,
} from '../../../../ecosystem/hooks/server-timing/server-timing';

type Handlers = Partial<Record<HTTPMethod, RequestHandler>>;
type Run = (path?: string, init?: RequestInit) => Promise<Response>;

async function makeApp(
    onRequest: Hook[],
    handlers: Handlers = { GET: () => Response.json({ ok: true }) }
): Promise<Run> {
    const burger = new Burger({
        globalHooks: { onRequest },
        apiRoutes: [
            {
                path: '/api',
                handlers,
                openapi: {},
            },
        ],
    });
    const handler = await burger.fetchHandler();
    return (path = '/api', init) =>
        handler(new Request(`http://localhost${path}`, init));
}

function durationOf(header: string, name: string): number | null {
    const match = header.match(
        new RegExp(`(?:^|, )${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')};dur=([0-9.]+)`)
    );
    return match ? Number(match[1]) : null;
}

describe('server-timing', () => {
    it('adds a total duration to a response', async () => {
        const run = await makeApp(
            [serverTiming()],
            {
                GET: async () => {
                    await Bun.sleep(2);
                    return Response.json({ ok: true });
                },
            }
        );
        const res = await run();
        expect(res.status).toBe(200);
        const header = res.headers.get('Server-Timing');
        expect(header).not.toBeNull();
        expect(header).toMatch(/^total;dur=[0-9.]+$/);
        expect(durationOf(header!, 'total')).toBeGreaterThanOrEqual(0);
    });

    it('records named spans with descriptions', async () => {
        const run = await makeApp(
            [serverTiming()],
            {
                GET: async (ctx: BurgerContext) => {
                    startTime(ctx, 'db', 'Database query');
                    await Bun.sleep(2);
                    endTime(ctx, 'db');
                    startTime(ctx, 'no-desc');
                    endTime(ctx, 'no-desc');
                    return Response.json({ ok: true });
                },
            }
        );
        const res = await run();
        const header = res.headers.get('Server-Timing') ?? '';
        expect(header).toMatch(
            /total;dur=[0-9.]+, db;dur=[0-9.]+;desc="Database query", no-desc;dur=[0-9.]+/
        );
        expect(durationOf(header, 'db')).toBeGreaterThanOrEqual(0);
        expect(durationOf(header, 'no-desc')).toBeGreaterThanOrEqual(0);
    });

    it('times a sync function and returns its value without making it async', async () => {
        const run = await makeApp(
            [serverTiming()],
            {
                GET: (ctx: BurgerContext) => {
                    const value = timing(ctx, 'sync-work', () => 42);
                    const isPromise =
                        value !== null &&
                        typeof value === 'object' &&
                        typeof (value as { then?: unknown }).then ===
                            'function';
                    return Response.json({ value, isPromise });
                },
            }
        );
        const res = await run();
        const body = (await res.json()) as {
            value: number;
            isPromise: boolean;
        };
        expect(body).toEqual({ value: 42, isPromise: false });
        expect(res.headers.get('Server-Timing')).toContain('sync-work;dur=');
    });

    it('times an async function and returns its resolved value', async () => {
        const run = await makeApp(
            [serverTiming()],
            {
                GET: async (ctx: BurgerContext) => {
                    const value = await timing(ctx, 'async-work', async () => {
                        await Bun.sleep(2);
                        return 'done';
                    });
                    return Response.json({ value });
                },
            }
        );
        const res = await run();
        expect(await res.json()).toEqual({ value: 'done' });
        const header = res.headers.get('Server-Timing') ?? '';
        expect(header).toContain('async-work;dur=');
        expect(durationOf(header, 'async-work')).toBeGreaterThanOrEqual(0);
    });

    it('records spans when sync and async functions throw or reject', async () => {
        const run = await makeApp(
            [serverTiming()],
            {
                GET: async (ctx: BurgerContext) => {
                    const caught: string[] = [];
                    try {
                        timing(ctx, 'sync-fail', () => {
                            throw new Error('sync boom');
                        });
                    } catch (error) {
                        caught.push((error as Error).message);
                    }
                    try {
                        await timing(ctx, 'async-fail', async () => {
                            await Bun.sleep(1);
                            throw new Error('async boom');
                        });
                    } catch (error) {
                        caught.push((error as Error).message);
                    }
                    return Response.json({ caught });
                },
            }
        );
        const res = await run();
        expect(await res.json()).toEqual({
            caught: ['sync boom', 'async boom'],
        });
        const header = res.headers.get('Server-Timing') ?? '';
        expect(header).toContain('sync-fail;dur=');
        expect(header).toContain('async-fail;dur=');
    });

    it('keeps the header on errors thrown by a timed function', async () => {
        const run = await makeApp(
            [serverTiming()],
            {
                GET: (ctx: BurgerContext) => {
                    timing(ctx, 'explode', () => {
                        throw new Error('handler boom');
                    });
                    return Response.json({ ok: true });
                },
            }
        );
        const res = await run();
        expect(res.status).toBe(500);
        const header = res.headers.get('Server-Timing') ?? '';
        expect(header).toContain('total;dur=');
        expect(header).toContain('explode;dur=');
    });

    it('adds the header to 500 errors and 404 responses', async () => {
        const run = await makeApp(
            [serverTiming()],
            {
                GET: () => {
                    throw new Error('boom');
                },
            }
        );
        const errorRes = await run();
        expect(errorRes.status).toBe(500);
        expect(errorRes.headers.get('Server-Timing')).toContain('total;dur=');

        const notFound = await run('/missing');
        expect(notFound.status).toBe(404);
        expect(notFound.headers.get('Server-Timing')).toContain(
            'total;dur='
        );
    });

    it('preserves existing Server-Timing values', async () => {
        const run = await makeApp(
            [serverTiming()],
            {
                GET: () =>
                    Response.json(
                        { ok: true },
                        { headers: { 'Server-Timing': 'custom;dur=1' } }
                    ),
            }
        );
        const header = (await run()).headers.get('Server-Timing') ?? '';
        expect(header).toContain('custom;dur=1');
        expect(header).toContain('total;dur=');
    });

    it('can be disabled globally or per request', async () => {
        const disabled = await makeApp(
            [serverTiming({ enabled: false })],
            {
                GET: (ctx: BurgerContext) => {
                    const value = timing(ctx, 'work', () => 7);
                    startTime(ctx, 'start');
                    endTime(ctx, 'start');
                    return Response.json({ value });
                },
            }
        );
        const disabledRes = await disabled();
        expect(await disabledRes.json()).toEqual({ value: 7 });
        expect(disabledRes.headers.get('Server-Timing')).toBeNull();

        const seen: string[] = [];
        const conditional = await makeApp(
            [
                serverTiming({
                    enabled: (ctx) => {
                        seen.push(ctx.url);
                        return ctx.url.includes('trace=1');
                    },
                }),
            ],
            { GET: () => Response.json({ ok: true }) }
        );
        expect(
            (await conditional('/api?trace=1')).headers.get('Server-Timing')
        ).toContain('total;dur=');
        expect(
            (await conditional('/api')).headers.get('Server-Timing')
        ).toBeNull();
        expect(seen.length).toBe(2);
    });

    it('does nothing when the hook is not installed', async () => {
        const run = await makeApp([], {
            GET: (ctx: BurgerContext) => {
                const value = timing(ctx, 'work', () => 9);
                startTime(ctx, 'noop');
                endTime(ctx, 'noop');
                return Response.json({ value });
            },
        });
        const res = await run();
        expect(await res.json()).toEqual({ value: 9 });
        expect(res.headers.get('Server-Timing')).toBeNull();
    });

    it('sanitizes metric names to valid tokens', async () => {
        const run = await makeApp(
            [serverTiming()],
            {
                GET: (ctx: BurgerContext) => {
                    startTime(
                        ctx,
                        'bad name;\r\nX-Injected: 1',
                        'desc'
                    );
                    endTime(ctx, 'bad name;\r\nX-Injected: 1');
                    startTime(ctx, '');
                    endTime(ctx, '');
                    return Response.json({ ok: true });
                },
            }
        );
        const res = await run();
        expect(res.headers.get('x-injected')).toBeNull();
        const header = res.headers.get('Server-Timing') ?? '';
        expect(header).not.toMatch(/[\r\n]/);
        const named = header
            .split(', ')
            .filter((part) => !part.startsWith('total;'));
        expect(named.length).toBe(2);
        for (const metric of named) {
            const metricName = metric.split(';')[0]!;
            expect(metricName).toMatch(
                /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
            );
        }
        expect(named[0]!.startsWith('bad-name')).toBe(true);
        expect(named[1]!.startsWith('metric;dur=')).toBe(true);
    });

    it('quotes and escapes descriptions without header injection', async () => {
        const run = await makeApp(
            [serverTiming()],
            {
                GET: (ctx: BurgerContext) => {
                    startTime(ctx, 'db', 'query "users" \\ path');
                    endTime(ctx, 'db');
                    startTime(ctx, 'evil', 'ok"\r\nX-Evil: yes');
                    endTime(ctx, 'evil');
                    return Response.json({ ok: true });
                },
            }
        );
        const res = await run();
        expect(res.headers.get('x-evil')).toBeNull();
        const header = res.headers.get('Server-Timing') ?? '';
        expect(header).not.toMatch(/[\r\n]/);
        expect(header).toContain('desc="query \\"users\\" \\\\ path"');
        expect(header).toContain('evil;dur=');
    });

    it('keeps per-request state separate for concurrent requests', async () => {
        const run = await makeApp(
            [serverTiming()],
            {
                GET: async (ctx: BurgerContext) => {
                    const url = new URL(ctx.url);
                    const name = url.searchParams.get('name') ?? 'work';
                    const delay = Number(
                        url.searchParams.get('delay') ?? '0'
                    );
                    await timing(ctx, name, () => Bun.sleep(delay));
                    return Response.json({ name });
                },
            }
        );
        const [alpha, beta] = await Promise.all([
            run('/api?name=alpha&delay=15'),
            run('/api?name=beta&delay=2'),
        ]);
        const alphaHeader = alpha.headers.get('Server-Timing') ?? '';
        const betaHeader = beta.headers.get('Server-Timing') ?? '';
        expect(alphaHeader).toContain('alpha;dur=');
        expect(alphaHeader).not.toContain('beta;dur=');
        expect(betaHeader).toContain('beta;dur=');
        expect(betaHeader).not.toContain('alpha;dur=');
    });
});
