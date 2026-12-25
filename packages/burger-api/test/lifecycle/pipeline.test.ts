/**
 * The hook pipeline: order, short-circuits, mappers, errors and response
 * validation, with synchronous and asynchronous steps.
 */
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { z } from 'zod';
import { BurgerContext } from '../../src/context/context';
import { compileHookPlan } from '../../src/lifecycle/pipeline';
import type { HookPlan } from '../../src/lifecycle/types';
import { Router } from '../../src/router/router';
import type { RequestHandler, RouteDefinition } from '../../src/types/index';

const makeCtx = () =>
    BurgerContext.create(new Request('http://t/x'), {
        route: { path: '/x', pattern: '/x' },
    });

const plan = (parts: Partial<HookPlan> = {}): HookPlan => ({
    beforeRoute: [],
    afterRoute: [],
    mapResponse: [],
    onError: [],
    debug: false,
    ...parts,
});

const run = (parts: Partial<HookPlan>, handler: RequestHandler) =>
    compileHookPlan(plan(parts), handler)(makeCtx(), 'GET');

/** A mapper that appends `tag` to the body. */
const append = (tag: string) => async (res: Response) =>
    new Response(`${await res.text()}+${tag}`, { status: res.status });

const routed = (def: Partial<RouteDefinition>, config = {}) => {
    const router = new Router({ engine: 'trie', debug: false, ...config });
    router.compile([{ path: '/x', ...def } as RouteDefinition]);
    return (init?: RequestInit) => router.fetch(new Request('http://t/x', init));
};

const errorLog = spyOn(console, 'error').mockImplementation(() => {});
afterEach(() => errorLog.mockClear());

describe('pipeline order', () => {
    /** Runs every stage once, each step finishing now or later. */
    const trace = async (later: boolean): Promise<string> => {
        const log: string[] = [];
        const step = (name: string, value?: unknown) => (): any => {
            log.push(name);
            return later ? Promise.resolve(value) : value;
        };
        const mapper = (name: string) => (res: Response) => {
            log.push(name);
            return later ? Promise.resolve(res) : res;
        };
        const res = run(
            {
                transform: { user: step('transform', 1) },
                validation: step('validation'),
                beforeRoute: [
                    step('before1', mapper('mapper1')),
                    step('before2', mapper('mapper2')),
                ],
                afterRoute: [step('after', mapper('afterMapper'))],
                mapResponse: [step('map')],
            },
            step('handler', new Response('ok'))
        );
        // Without a promise in the plan, none is created.
        expect(res instanceof Promise).toBe(later);
        expect(await (await res).text()).toBe('ok');
        return log.join(' ');
    };
    const expected =
        'transform validation before1 before2 handler mapper2 mapper1 after afterMapper map';

    it('synchronous steps', async () => expect(await trace(false)).toBe(expected));
    it('asynchronous steps', async () => expect(await trace(true)).toBe(expected));

    it('continues after one async step in the middle', async () => {
        const log: string[] = [];
        const res = await run(
            {
                beforeRoute: [
                    () => void log.push('1'),
                    async () => void log.push('2'),
                    () => void log.push('3'),
                ],
            },
            () => (log.push('h'), new Response('ok'))
        );
        expect(res.status).toBe(200);
        expect(log.join('')).toBe('123h');
    });
});

describe('beforeRoute', () => {
    for (const later of [false, true]) {
        it(`a Response skips later hooks and the handler (${later ? 'async' : 'sync'})`, async () => {
            let ran = 0;
            const blocked = new Response('blocked', { status: 403 });
            const res = await run(
                {
                    beforeRoute: [
                        () => append('mapped') as never,
                        () => (later ? Promise.resolve(blocked) : blocked),
                        () => void ran++,
                    ],
                },
                () => (ran++, new Response('no'))
            );
            expect(ran).toBe(0);
            expect(res.status).toBe(403);
            // Mappers collected before the short-circuit still apply.
            expect(await res.text()).toBe('blocked+mapped');
        });
    }

    it('mappers apply last one first', async () => {
        const res = await run(
            {
                beforeRoute: [
                    () => append('first') as never,
                    async () => append('second') as never,
                ],
            },
            () => new Response('body')
        );
        expect(await res.text()).toBe('body+second+first');
    });
});

describe('response hooks', () => {
    it('a Response replaces and later hooks still run', async () => {
        const res = await run(
            {
                afterRoute: [() => new Response('new', { status: 202 })],
                mapResponse: [async () => append('mapped')],
            },
            () => new Response('old')
        );
        expect(res.status).toBe(202);
        expect(await res.text()).toBe('new+mapped');
    });
});

describe('transform', () => {
    it('adds values and drops reserved keys', async () => {
        const res = await run(
            {
                transform: {
                    tenant: () => 'acme',
                    params: () => 'HACK',
                    env: () => 'HACK',
                    ip: () => '203.0.113.7',
                },
            },
            (ctx) =>
                Response.json({
                    tenant: (ctx as unknown as { tenant: string }).tenant,
                    params: ctx.params,
                    env: ctx.env ?? null,
                    ip: ctx.ip ?? null,
                })
        );
        expect(await res.json()).toEqual({
            tenant: 'acme',
            params: {},
            env: null,
            ip: null,
        });
    });
});

describe('errors', () => {
    const fail = () => {
        throw new Error('boom');
    };
    const mapperThatFails = (() => fail) as never;
    const ok = () => new Response('ok');
    const cases: [string, Partial<HookPlan>, RequestHandler][] = [
        ['transform', { transform: { a: fail } }, ok],
        ['validation', { validation: fail }, ok],
        ['beforeRoute', { beforeRoute: [fail] }, ok],
        ['handler', { beforeRoute: [() => {}] }, fail],
        ['mapper', { beforeRoute: [mapperThatFails] }, ok],
        ['afterRoute', { afterRoute: [fail] }, ok],
        ['mapResponse', { mapResponse: [fail] }, ok],
    ];
    for (const [stage, parts, handler] of cases) {
        for (const later of [false, true]) {
            it(`${stage} reaches onError, nearest first (${later ? 'after an async step' : 'sync'})`, async () => {
                const res = await run(
                    {
                        ...parts,
                        transform: {
                            ...(later && { wait: async () => 1 }),
                            ...parts.transform,
                        },
                        onError: [
                            () => undefined,
                            (e) => new Response(`caught:${e.message}`, { status: 418 }),
                            () => new Response('too far'),
                        ],
                    },
                    handler
                );
                expect(res.status).toBe(418);
                expect(await res.text()).toBe('caught:boom');
            });
        }
    }

    it('a rejected step renders a generic 500 without onError', async () => {
        const res = await run({ beforeRoute: [async () => fail()] }, ok);
        expect(res.status).toBe(500);
        expect(await res.text()).not.toContain('boom');
    });
});

describe('through the router', () => {
    it('invalid input answers 422 before the hooks run', async () => {
        let ran = 0;
        const fetch = routed({
            handlers: { POST: () => new Response('no') },
            schema: { post: { body: z.object({ name: z.string() }) } },
            hooks: { beforeRoute: [() => void ran++] },
        });
        const res = await fetch({
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{"name":1}',
        });
        expect(res.status).toBe(422);
        expect(ran).toBe(0);
    });

    it('response validation in enforce mode replaces a bad response', async () => {
        const fetch = routed(
            {
                handlers: { GET: () => Response.json({ id: 123 }) },
                schema: { get: { response: { 200: z.object({ id: z.string() }) } } },
                hooks: { afterRoute: [() => append('after')] },
            },
            { validation: { responseValidation: 'enforce' } }
        );
        const res = await fetch();
        expect(res.status).toBe(500);
        // Later response hooks run on the replacement.
        expect(await res.text()).toEndWith('+after');
    });

    it('a body schema alone never clones the response', async () => {
        let clones = 0;
        class SpyResponse extends Response {
            override clone(): Response {
                clones++;
                return super.clone();
            }
        }
        const fetch = routed({
            handlers: {
                POST: () =>
                    new SpyResponse('{"ok":true}', {
                        headers: { 'content-type': 'application/json' },
                    }),
            },
            schema: { post: { body: z.object({ name: z.string() }) } },
            hooks: { beforeRoute: [() => {}] },
        });
        const res = await fetch({
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{"name":"x"}',
        });
        expect(res.status).toBe(200);
        expect(clones).toBe(0);
    });

    it('HEAD uses GET, and an unknown method answers 405 with Allow', async () => {
        const fetch = routed({
            handlers: { GET: () => new Response('x', { headers: { 'x-m': '1' } }) },
            hooks: { beforeRoute: [() => {}] },
        });
        const head = await fetch({ method: 'HEAD' });
        expect(head.status).toBe(200);
        expect(head.headers.get('x-m')).toBe('1');
        const post = await fetch({ method: 'POST' });
        expect(post.status).toBe(405);
        expect(post.headers.get('allow')).toContain('GET');
    });

    it('works where code generation is forbidden (Cloudflare Workers)', async () => {
        const RealFunction = globalThis.Function;
        globalThis.Function = class {
            constructor() {
                throw new EvalError('Code generation from strings disallowed');
            }
        } as never;
        try {
            const fetch = routed({
                handlers: { GET: () => new Response('ok') },
                hooks: { beforeRoute: [() => {}] },
            });
            expect(await (await fetch()).text()).toBe('ok');
        } finally {
            globalThis.Function = RealFunction;
        }
    });
});
