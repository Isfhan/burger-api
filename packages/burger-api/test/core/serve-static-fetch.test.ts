/**
 * `serve()` on Bun: static API routes are served through `fetch` unless a
 * pattern route is in Bun's native table (Bun would match it first).
 */
import { describe, it, expect, afterEach, spyOn } from 'bun:test';
import { Burger } from '../../src/index';
import { Server } from '../../src/core/server';
import { freePort } from '../free-port';

const apps: Burger[] = [];
afterEach(() => {
    while (apps.length > 0) apps.pop()!.getServer()?.stop();
});

async function start(app: Burger) {
    apps.push(app);
    const spy = spyOn(Server.prototype, 'start');
    try {
        const port = await freePort();
        await app.serve(port, () => {});
        const opts = spy.mock.calls[0]![0] as { staticRoutes: object };
        return { native: Object.keys(opts.staticRoutes), base: `http://localhost:${port}` };
    } finally {
        spy.mockRestore();
    }
}

describe('serve() static API routes', () => {
    it('serves static API routes through fetch when no pattern route exists', async () => {
        const { native, base } = await start(
            new Burger({
                apiRoutes: [
                    {
                        path: '/api/hello',
                        handlers: { GET: () => Response.json({ hello: 'world' }) },
                    },
                ],
            })
        );
        expect(native).not.toContain('/api/hello');

        const res = await fetch(`${base}/api/hello`);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ hello: 'world' });

        const head = await fetch(`${base}/api/hello`, { method: 'HEAD' });
        expect(head.status).toBe(200);

        const post = await fetch(`${base}/api/hello`, { method: 'POST' });
        expect(post.status).toBe(405);
        expect(post.headers.get('allow')).toContain('GET');

        const slash = await fetch(`${base}/api/hello/`);
        expect(slash.status).toBe(200);
    });

    it('keeps static API routes native when a pattern route exists', async () => {
        const { native, base } = await start(
            new Burger({
                apiRoutes: [
                    {
                        path: '/users/me',
                        handlers: { GET: () => Response.json({ who: 'me' }) },
                    },
                    {
                        path: '/users/:id',
                        handlers: {
                            GET: (ctx: any) => Response.json({ id: ctx.params.id }),
                        },
                    },
                ],
            })
        );
        expect(native).toContain('/users/me');
        expect(await (await fetch(`${base}/users/me`)).json()).toEqual({ who: 'me' });
        expect(await (await fetch(`${base}/users/42`)).json()).toEqual({ id: '42' });
    });
});
