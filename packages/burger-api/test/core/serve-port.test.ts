/**
 * `serve()` resolves with the port it bound. With port 0 the OS picks a
 * free port, and the log line shows that port, not 0.
 */
import { describe, it, expect, afterEach, spyOn } from 'bun:test';
import { Burger } from '../../src/index';
import { freePort } from '../free-port';

const apps: Burger[] = [];
afterEach(() => {
    while (apps.length > 0) apps.pop()!.getServer()?.stop();
});

function makeApp(): Burger {
    const app = new Burger({
        apiRoutes: [
            {
                path: '/api/hello',
                handlers: { GET: () => Response.json({ hello: 'port' }) },
            },
        ],
    });
    apps.push(app);
    return app;
}

describe('serve() port', () => {
    it('serve(0) resolves with the bound port and logs it', async () => {
        const log = spyOn(console, 'log').mockImplementation(() => {});
        try {
            const port = await makeApp().serve(0);
            expect(port).toBeGreaterThan(0);
            const res = await fetch(`http://localhost:${port}/api/hello`);
            expect(await res.json()).toEqual({ hello: 'port' });
            const line = log.mock.calls.map((c) => String(c[0])).join('\n');
            expect(line).toContain(`:${port}`);
            expect(line).not.toContain(':0\n');
            expect(line.endsWith(':0')).toBe(false);
        } finally {
            log.mockRestore();
        }
    });

    it('resolves with the port it was given', async () => {
        const wanted = await freePort();
        const port = await makeApp().serve(wanted, () => {});
        expect(port).toBe(wanted);
    });

    it('rejects an invalid port with a plain message', async () => {
        await expect(makeApp().serve(70000)).rejects.toThrow(
            '[burger-api] Invalid port 70000. Use an integer from 0 to 65535.'
        );
    });
});
