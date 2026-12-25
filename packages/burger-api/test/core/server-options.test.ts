/**
 * New Bun server options next to `tls`: validation, forwarding to the
 * adapter only when set, and fetchHandler warnings.
 */
import { describe, it, expect, afterEach, spyOn } from 'bun:test';
import { Burger } from '../../src/index';
import { Server } from '../../src/core/server';
import { freePort } from '../free-port';

const apiRoutes = [
    {
        path: '/api/ping',
        handlers: { GET: () => new Response('pong') },
    },
];

const apps: Burger[] = [];
afterEach(async () => {
    while (apps.length > 0) {
        await apps.pop()!.stop();
    }
});

describe('idleTimeout option', () => {
    it('rejects values outside 0 to 255 or non-integers at startup', () => {
        for (const value of [-1, 256, 1.5, Number.NaN, '30']) {
            expect(
                () =>
                    new Burger({
                        idleTimeout: value as number,
                    })
            ).toThrow('[burger-api] Invalid idleTimeout');
        }
    });

    it('accepts 0 and 255', async () => {
        for (const idleTimeout of [0, 255]) {
            const app = new Burger({ idleTimeout, apiRoutes });
            apps.push(app);
            const port = await app.serve(0);
            const res = await fetch(`http://127.0.0.1:${port}/api/ping`);
            expect(await res.text()).toBe('pong');
        }
    });
});

describe('server options forwarding', () => {
    async function startOptions(app: Burger) {
        apps.push(app);
        const start = spyOn(Server.prototype, 'start');
        try {
            const port = await freePort();
            await app.serve(port, () => {});
            return start.mock.calls[0]![0] as {
                idleTimeout?: number;
                reusePort?: boolean;
                http2?: boolean;
            };
        } finally {
            start.mockRestore();
        }
    }

    it('omits idleTimeout, reusePort and http2 when unset', async () => {
        const opts = await startOptions(new Burger({ apiRoutes }));
        expect(opts.idleTimeout).toBeUndefined();
        expect(opts.reusePort).toBeUndefined();
        expect(opts.http2).toBeUndefined();
    });

    it('passes them only when set, including false and 0', async () => {
        const opts = await startOptions(
            new Burger({
                apiRoutes,
                idleTimeout: 30,
                reusePort: true,
                http2: true,
            })
        );
        expect(opts.idleTimeout).toBe(30);
        expect(opts.reusePort).toBe(true);
        expect(opts.http2).toBe(true);

        const explicit = await startOptions(
            new Burger({
                apiRoutes,
                idleTimeout: 0,
                reusePort: false,
                http2: false,
            })
        );
        expect(explicit.idleTimeout).toBe(0);
        expect(explicit.reusePort).toBe(false);
        expect(explicit.http2).toBe(false);
    });

    it('serves HTTP/2 when http2 is true', async () => {
        const app = new Burger({ http2: true, apiRoutes });
        apps.push(app);
        const port = await app.serve(0);
        const http2 = await import('node:http2');
        const client = http2.connect(`http://127.0.0.1:${port}`);
        try {
            const req = client.request({ ':path': '/api/ping' });
            let body = '';
            req.on('data', (chunk) => {
                body += chunk.toString();
            });
            const headers = await new Promise<{ ':status'?: number }>(
                (resolve, reject) => {
                    req.on('response', resolve);
                    req.on('error', reject);
                }
            );
            await new Promise<void>((resolve, reject) => {
                req.on('end', resolve);
                req.on('error', reject);
            });
            expect(headers[':status']).toBe(200);
            expect(body).toBe('pong');
        } finally {
            client.close();
        }
    });

    it('warns when serve-only options are used with fetchHandler()', async () => {
        const warn = spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const app = new Burger({
                apiRoutes,
                tls: { cert: 'x', key: 'y' },
                idleTimeout: 30,
                reusePort: true,
                http2: true,
            });
            await app.fetchHandler();
            const lines = warn.mock.calls
                .map((call) => String(call[0]))
                .join('\n');
            expect(lines).toContain('tls');
            expect(lines).toContain('idleTimeout');
            expect(lines).toContain('reusePort');
            expect(lines).toContain('http2');
        } finally {
            warn.mockRestore();
        }
    });
});
