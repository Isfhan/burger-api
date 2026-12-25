/**
 * health-check hook: live/ready endpoints, parallel checks with timeouts,
 * no-store caching, GET/HEAD only, per-app stopping state, and no error text
 * in the response body.
 */
import { describe, it, expect } from 'bun:test';
import { Burger } from '../../src/index';
import {
    healthCheck,
    type HealthCheckOptions,
} from '../../../../ecosystem/hooks/health-check/health-check';

async function makeHandler(options: HealthCheckOptions = {}) {
    const burger = new Burger({
        apiRoutes: [
            {
                path: '/api',
                handlers: { GET: () => Response.json({ ok: true }) },
            },
        ],
        globalHooks: { onRequest: [healthCheck(options)] },
    });
    const handler = await burger.fetchHandler();
    return {
        burger,
        request: (path: string, init?: RequestInit) =>
            handler(new Request(`http://localhost${path}`, init)),
    };
}

describe('health-check', () => {
    it('returns 200 for live even while stopping, with no-store', async () => {
        const { burger, request } = await makeHandler();
        burger.markStopping();
        const res = await request('/livez');
        expect(res.status).toBe(200);
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        expect(res.headers.get('Content-Type')).toContain('application/json');
        expect(await res.json()).toEqual({ status: 'ok', checks: {} });
    });

    it('returns 200 for ready when every check passes', async () => {
        const { request } = await makeHandler({
            checks: {
                db: () => true,
                cache: async () => true,
            },
        });
        const res = await request('/readyz');
        expect(res.status).toBe(200);
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        expect(await res.json()).toEqual({
            status: 'ok',
            checks: { db: 'ok', cache: 'ok' },
        });
    });

    it('returns 503 for failed, throwing, rejecting or timed out checks without error text', async () => {
        const { request } = await makeHandler({
            timeout: 40,
            checks: {
                ok: () => true,
                no: () => false,
                throws: () => {
                    throw new Error('secret-password-123');
                },
                rejects: async () => {
                    throw new Error('secret-db-host');
                },
                slow: () => new Promise<boolean>(() => {}),
            },
        });
        const res = await request('/readyz');
        expect(res.status).toBe(503);
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        const text = await res.text();
        expect(text).not.toContain('secret');
        expect(JSON.parse(text)).toEqual({
            status: 'fail',
            checks: {
                ok: 'ok',
                no: 'fail',
                throws: 'fail',
                rejects: 'fail',
                slow: 'fail',
            },
        });
    });

    it('returns 503 for ready while the app is stopping, even when checks pass', async () => {
        const { burger, request } = await makeHandler({
            checks: { db: () => true },
        });
        expect((await request('/readyz')).status).toBe(200);
        burger.markStopping();
        const res = await request('/readyz');
        expect(res.status).toBe(503);
        expect(await res.json()).toEqual({
            status: 'fail',
            checks: { db: 'ok' },
        });
    });

    it('runs checks in parallel', async () => {
        let started = 0;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const check = async (): Promise<boolean> => {
            started++;
            if (started === 2) release();
            await gate;
            return true;
        };
        const { request } = await makeHandler({
            timeout: 500,
            checks: { a: check, b: check },
        });
        const res = await request('/readyz');
        expect(res.status).toBe(200);
        expect(started).toBe(2);
    });

    it('times out each check independently and bounds total wait', async () => {
        let resolveLate!: (value: boolean) => void;
        const late = new Promise<boolean>((resolve) => {
            resolveLate = resolve;
        });
        const { request } = await makeHandler({
            timeout: 50,
            checks: {
                late: () => late,
                fast: () => true,
            },
        });
        const started = Date.now();
        const res = await request('/readyz');
        const elapsed = Date.now() - started;
        expect(res.status).toBe(503);
        expect(elapsed).toBeLessThan(300);
        resolveLate(true);
        const body = (await res.json()) as { checks: Record<string, string> };
        expect(body.checks).toEqual({ late: 'fail', fast: 'ok' });
    });

    it('passes the context to checks and ignores the query string', async () => {
        let seen = '';
        const { request } = await makeHandler({
            ready: '/health/ready',
            live: '/health/live',
            checks: {
                header: (ctx) => {
                    seen = ctx.headers.get('x-probe') ?? '';
                    return true;
                },
            },
        });
        const res = await request('/health/ready?cache=0', {
            headers: { 'x-probe': 'probe-value' },
        });
        expect(res.status).toBe(200);
        expect(seen).toBe('probe-value');
        expect((await request('/readyz')).status).toBe(404);
    });

    it('allows GET and HEAD only', async () => {
        let calls = 0;
        const { request } = await makeHandler({
            checks: {
                count: () => {
                    calls++;
                    return true;
                },
            },
        });
        for (const path of ['/livez', '/readyz']) {
            const res = await request(path, { method: 'POST' });
            expect(res.status).toBe(405);
            expect(res.headers.get('Allow')).toBe('GET, HEAD');
            expect(res.headers.get('Cache-Control')).toBe('no-store');
        }
        expect(calls).toBe(0);

        const head = await request('/readyz', { method: 'HEAD' });
        expect(head.status).toBe(200);
        expect(head.headers.get('Cache-Control')).toBe('no-store');
        expect(head.headers.get('Content-Type')).toContain('application/json');
        expect(await head.text()).toBe('');
        expect(calls).toBe(1);
    });

    it('rejects an invalid timeout at creation time', () => {
        expect(() => healthCheck({ timeout: 0 })).toThrow(
            '[burger-api] Invalid healthCheck timeout'
        );
        expect(() => healthCheck({ timeout: Number.NaN })).toThrow(
            '[burger-api] Invalid healthCheck timeout'
        );
    });
});
