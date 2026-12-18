/**
 * Routes that validate only a JSON body: the valid case and every case
 * that falls back to the full check.
 */
import { describe, it, expect } from 'bun:test';
import { z } from 'zod';
import { Burger } from '../../src/index';

const JSON_HEADERS = { 'Content-Type': 'application/json' };

async function post(
    body: string,
    schemaBody: z.ZodTypeAny = z.object({ name: z.string() })
): Promise<Response> {
    const burger = new Burger({
        apiRoutes: [
            {
                path: '/api',
                handlers: {
                    POST: async (ctx: any) =>
                        Response.json({
                            validated: ctx.validated.body,
                            text: await ctx.text(),
                        }),
                },
                schema: { post: { body: schemaBody } } as never,
            },
        ],
    });
    const handler = await burger.fetchHandler();
    return handler(
        new Request('http://localhost/api', {
            method: 'POST',
            headers: JSON_HEADERS,
            body,
        })
    );
}

describe('JSON body-only validation', () => {
    it('stores the parsed body and keeps ctx.text() readable', async () => {
        const res = await post('{"name":"alice"}');
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            validated: { name: 'alice' },
            text: '{"name":"alice"}',
        });
    });

    it('returns 422 with the issue path for an invalid body', async () => {
        const res = await post('{"name":1}');
        expect(res.status).toBe(422);
        const data = await res.json();
        expect(JSON.stringify(data)).toContain('name');
    });

    it('returns 400 for malformed JSON', async () => {
        const res = await post('{"name":');
        expect(res.status).toBe(400);
    });

    it('returns 422 for a blank body on a required schema', async () => {
        const res = await post('  ');
        expect(res.status).toBe(422);
    });

    it('accepts a blank body on an optional schema', async () => {
        const res = await post('', z.object({ name: z.string() }).optional());
        expect(res.status).toBe(200);
    });

    it('returns 422 when the validator throws', async () => {
        const throwing = z.object({ name: z.string() }).transform(() => {
            throw new Error('boom');
        });
        const res = await post('{"name":"alice"}', throwing);
        expect(res.status).toBe(422);
    });
});
