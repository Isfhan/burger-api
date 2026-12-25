/**
 * A handler always gets its params and `validated`, however its code is
 * written: on one line (minified), with a URL in a string, through a helper.
 */
import { describe, it, expect } from 'bun:test';
import { z } from 'zod';
import { Router } from '../../src/router/router';
import type { BurgerContext } from '../../src/context/context';
import type { RouteDefinition } from '../../src/types/index';

function nativeGet(router: Router, path: string) {
    const handlers = router.nativeRoutes()[path];
    if (!handlers) throw new Error(`no native route: ${path}`);
    return handlers.GET!;
}

describe('handler inputs', () => {
    it('gives params to a one-line handler with a URL in a string', async () => {
        // Built from text: this is what a minified bundle looks like.
        const GET = new Function(
            'ctx',
            "const base='https://x.dev/';return Response.json({url:base+ctx.params.id})"
        ) as (ctx: BurgerContext) => Response;
        const file = new Function(
            'ctx',
            "const base='https://x.dev/';return Response.json(ctx.wildcardParams)"
        ) as (ctx: BurgerContext) => Response;
        const router = new Router();
        router.compile([
            { path: '/api/u/:id', handlers: { GET } },
            { path: '/api/f/*', handlers: { GET: file }, isWildcard: true },
        ] as unknown as RouteDefinition[]);

        const user = await nativeGet(router, '/api/u/:id')(
            new Request('http://t/api/u/7')
        );
        expect(await user.json()).toEqual({ url: 'https://x.dev/7' });
        const files = await nativeGet(router, '/api/f/*')(
            new Request('http://t/api/f/a/b')
        );
        expect(await files.json()).toEqual(['a', 'b']);
    });

    it('gives params to a helper that receives the context', async () => {
        const readId = (ctx: BurgerContext) => ctx.params.id;
        const defs = [
            {
                path: '/api/escape/:id',
                handlers: {
                    GET: (ctx: BurgerContext) =>
                        Response.json({ id: readId(ctx) }),
                },
            } as unknown as RouteDefinition,
        ];
        const router = new Router();
        router.compile(defs);

        // Native dispatch (no ctxInit): everything is derived from the URL.
        const res = await nativeGet(router, '/api/escape/:id')!(
            new Request('http://t/api/escape/7')
        );
        expect(await res.json()).toEqual({ id: '7' });
    });

    it('a params validator still receives extracted params', async () => {
        const defs = [
            {
                path: '/api/v/:id',
                handlers: {
                    // Reads only `validated` — params are consumed by the
                    // framework, not the handler.
                    GET: (ctx: BurgerContext) =>
                        Response.json({
                            id: (
                                ctx.validated as {
                                    params: { id: string };
                                }
                            ).params.id,
                        }),
                },
                schema: { get: { params: z.object({ id: z.string() }) } },
            } as unknown as RouteDefinition,
        ];
        const router = new Router();
        router.compile(defs);
        const res = await nativeGet(router, '/api/v/:id')!(
            new Request('http://t/api/v/42')
        );
        expect(await res.json()).toEqual({ id: '42' });
    });

    it('sets ctx.route', async () => {
        const defs = [
            {
                path: '/api/r/:id',
                handlers: {
                    GET: (ctx: BurgerContext) =>
                        Response.json({ route: ctx.route }),
                },
            } as unknown as RouteDefinition,
        ];
        const router = new Router();
        router.compile(defs);
        const res = await nativeGet(router, '/api/r/:id')!(
            new Request('http://t/api/r/9')
        );
        expect(await res.json()).toEqual({
            route: { path: '/api/r/9', pattern: '/api/r/:id' },
        });
    });

    it('sets an empty validated for a method without a schema', async () => {
        const defs = [
            {
                path: '/api/bag',
                handlers: {
                    GET: (ctx: BurgerContext) =>
                        Response.json({ validated: ctx.validated ?? null }),
                },
                // Schema for another method only: GET has no validators.
                schema: { post: { body: z.object({ x: z.string() }) } },
            } as unknown as RouteDefinition,
        ];
        const router = new Router();
        router.compile(defs);
        const res = await router.fetch(new Request('http://t/api/bag'));
        expect(await res.json()).toEqual({ validated: {} });
    });
});
