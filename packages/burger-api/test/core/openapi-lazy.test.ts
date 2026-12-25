/** The OpenAPI document is built on first use, and at startup in dev. */
import { describe, expect, it } from 'bun:test';
import * as v from 'valibot';
import { Burger } from '../../src/index';

async function start(debug: boolean) {
    let builds = 0;
    const app = new Burger({
        debug,
        apiRoutes: [
            {
                path: '/api/x',
                handlers: { POST: () => new Response('ok') },
                schema: { post: { body: v.object({ name: v.string() }) } },
            },
        ],
        openapi: {
            mapJsonSchema: {
                valibot: () => (builds++, { type: 'object' }),
            },
        },
    });
    const fetch = await app.fetchHandler();
    const get = (path: string) => fetch(new Request(`http://t${path}`));
    return { get, builds: () => builds };
}

describe('OpenAPI document', () => {
    it('is built once, on the first request that needs it', async () => {
        const app = await start(false);
        expect(app.builds()).toBe(0);
        const [spec, docs] = await Promise.all([
            app.get('/openapi.json'),
            app.get('/docs'),
        ]);
        expect(((await spec.json()) as any).paths['/api/x'].post).toBeDefined();
        expect(docs.status).toBe(200);
        expect(app.builds()).toBe(1);
    });

    it('is built at startup in dev', async () => {
        const app = await start(true);
        expect(app.builds()).toBe(1);
    });
});
