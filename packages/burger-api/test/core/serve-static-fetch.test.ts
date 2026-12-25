/**
 * `serve()` on Bun: API routes are served by Bun's own router. Only a static
 * path that is also a WebSocket path goes through `fetch`.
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
    it('serves static API routes natively', async () => {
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
        expect(native).toContain('/api/hello');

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

    it('a path can be both a static API route and a WebSocket route', async () => {
        const { native, base } = await start(
            new Burger({
                apiRoutes: [
                    {
                        path: '/chat',
                        handlers: { GET: () => Response.json({ rooms: 1 }) },
                    },
                    {
                        path: '/other',
                        handlers: { GET: () => Response.json({ ok: true }) },
                    },
                ],
                wsRoutes: [
                    {
                        path: '/chat',
                        handlers: { message: (ws: any, m: any) => ws.sendText(`echo ${m}`) },
                    },
                ],
            })
        );
        expect(native).toContain('/other');
        expect(native).not.toContain('/chat');
        expect(await (await fetch(`${base}/chat`)).json()).toEqual({ rooms: 1 });

        const ws = new WebSocket(`${base.replace('http', 'ws')}/chat`);
        const answer = await new Promise((resolve, reject) => {
            ws.onopen = () => ws.send('hi');
            ws.onmessage = (event) => resolve(event.data);
            ws.onerror = () => reject(new Error('upgrade failed'));
        });
        ws.close();
        expect(answer).toBe('echo hi');
    });

    it('an app with many pattern routes answers the same, without the Bun router', async () => {
        const { native, base } = await start(
            new Burger({
                apiRoutes: [
                    {
                        path: '/r1/me',
                        handlers: { GET: () => Response.json('static') },
                    },
                    ...Array.from({ length: 70 }, (_, i) => ({
                        path: `/r${i}/:id`,
                        handlers: {
                            GET: (ctx: any) => Response.json([i, ctx.params.id]),
                        },
                    })),
                ],
            })
        );
        expect(native).not.toContain('/r1/:id');
        expect(native).toContain('/docs');
        const get = async (path: string, init?: RequestInit) => fetch(base + path, init);
        expect(await (await get('/r1/me')).json()).toBe('static');
        expect(await (await get('/r1/x?y=1')).json()).toEqual([1, 'x']);
        expect(await (await get('/r69/a%20b/')).json()).toEqual([69, 'a b']);
        expect((await get('/r70/x')).status).toBe(404);
        expect((await get('/r1/x', { method: 'POST' })).status).toBe(405);
        expect((await get('/docs')).status).toBe(200);
    });
});
