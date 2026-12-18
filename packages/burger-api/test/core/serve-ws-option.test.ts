/**
 * `serve()` passes Bun a websocket handler only when the app has WebSocket
 * routes. Without them, no websocket option and no upgrade probe.
 */
import { describe, it, expect, afterEach, spyOn } from 'bun:test';
import { Burger } from '../../src/index';
import { Server } from '../../src/core/server';
import type { BurgerWS } from '../../src/ws/types';
import { freePort } from '../free-port';

const apiRoutes = [
    {
        path: '/api/hello',
        handlers: { GET: () => Response.json({ hello: 'world' }) },
    },
];

const apps: Burger[] = [];
afterEach(() => {
    while (apps.length > 0) apps.pop()!.getServer()?.stop();
});

async function startOptions(app: Burger) {
    apps.push(app);
    const start = spyOn(Server.prototype, 'start');
    try {
        const port = await freePort();
        await app.serve(port, () => {});
        return { opts: start.mock.calls[0]![0] as { websocket?: unknown }, port };
    } finally {
        start.mockRestore();
    }
}

describe('serve() websocket option', () => {
    it('omits the websocket option when there are no WebSocket routes', async () => {
        const { opts, port } = await startOptions(new Burger({ apiRoutes }));
        expect(opts.websocket).toBeUndefined();
        const res = await fetch(`http://localhost:${port}/nope`);
        expect(res.status).toBe(404);
    });

    it('passes the websocket option when WebSocket routes exist', async () => {
        const { opts } = await startOptions(
            new Burger({
                apiRoutes,
                wsRoutes: [
                    {
                        path: '/ws/echo',
                        handlers: {
                            message(ws: BurgerWS, message: string | Buffer) {
                                ws.send(message.toString());
                            },
                        },
                    },
                ],
            })
        );
        expect(opts.websocket).toBeDefined();
    });
});
