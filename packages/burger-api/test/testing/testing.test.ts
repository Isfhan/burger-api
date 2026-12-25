/**
 * `burger-api/testing`: in-process requests through fetchHandler(), body
 * encoding, method helpers, promise input and reuse across requests.
 */
import { describe, it, expect, spyOn } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { Burger } from '../../src/index';
import { createTestApp } from '../../src/testing/index';
import type { BurgerContext } from '../../src/context/context';

async function describeRequest(ctx: BurgerContext) {
    const contentType = ctx.headers.get('content-type') ?? '';
    let body: unknown = null;
    if (contentType.includes('multipart/form-data')) {
        const form = await ctx.formData();
        const file = form.get('file');
        body = {
            name: form.get('name'),
            file: file instanceof File ? await file.text() : null,
        };
    } else if (contentType.includes('application/x-www-form-urlencoded')) {
        const form = await ctx.formData();
        body = { name: form.get('name') };
    } else if (contentType.includes('json')) {
        body = await ctx.json();
    } else if (ctx.body !== null) {
        body = await ctx.text();
    }
    return Response.json({ method: ctx.method, contentType, body });
}

function echoApp(): Burger {
    return new Burger({
        apiRoutes: [
            {
                path: '/api/echo',
                handlers: {
                    GET: (ctx: BurgerContext) =>
                        Response.json({
                            method: ctx.method,
                            q: ctx.query.q ?? null,
                        }),
                    POST: describeRequest,
                    PUT: describeRequest,
                    PATCH: describeRequest,
                    DELETE: describeRequest,
                },
            },
            {
                path: '/api/users',
                handlers: {
                    POST: async (ctx: BurgerContext) => {
                        const body = await ctx.json<{ name: string }>();
                        return Response.json(
                            { id: 1, name: body.name },
                            { status: 201 }
                        );
                    },
                },
                schema: {
                    post: { body: z.object({ name: z.string().min(1) }) },
                },
            },
            {
                path: '/api/health',
                handlers: {
                    GET: () => Response.json({ ok: true }),
                },
            },
        ],
    });
}

describe('createTestApp', () => {
    it('sends GET requests and reads query strings', async () => {
        const app = createTestApp(echoApp());
        const res = await app.get('/api/echo?q=burger');
        expect(res).toBeInstanceOf(Response);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ method: 'GET', q: 'burger' });
    });

    it('sends plain objects and arrays as JSON', async () => {
        const app = createTestApp(echoApp());
        const objectRes = await app.post('/api/echo', { name: 'Ada' });
        expect(await objectRes.json()).toEqual({
            method: 'POST',
            contentType: 'application/json',
            body: { name: 'Ada' },
        });

        const arrayRes = await app.post('/api/echo', [1, 2, 3]);
        expect(await arrayRes.json()).toEqual({
            method: 'POST',
            contentType: 'application/json',
            body: [1, 2, 3],
        });
    });

    it('keeps explicit content-type headers on JSON bodies', async () => {
        const app = createTestApp(echoApp());
        const res = await app.post(
            '/api/echo',
            { name: 'Ada' },
            {
                headers: {
                    'Content-Type': 'application/vnd.api+json',
                    'X-Test': '1',
                },
            }
        );
        const body = (await res.json()) as {
            contentType: string;
            body: unknown;
        };
        expect(body.contentType).toBe('application/vnd.api+json');
        expect(body.body).toEqual({ name: 'Ada' });

        const withHeaders = await app.post(
            '/api/echo',
            { name: 'Grace' },
            { headers: new Headers([['X-From', 'headers']]) }
        );
        expect(withHeaders.status).toBe(200);
    });

    it('sends strings as-is', async () => {
        const app = createTestApp(echoApp());
        const res = await app.post('/api/echo', 'plain text');
        const body = (await res.json()) as {
            contentType: string;
            body: unknown;
        };
        expect(body.contentType).not.toContain('application/json');
        expect(body.body).toBe('plain text');
    });

    it('sends FormData as-is with a multipart boundary', async () => {
        const app = createTestApp(echoApp());
        const form = new FormData();
        form.append('name', 'Ada');
        form.append('file', new File(['file body'], 'note.txt', { type: 'text/plain' }));
        const res = await app.post('/api/echo', form);
        const body = (await res.json()) as {
            contentType: string;
            body: { name: string; file: string };
        };
        expect(body.contentType).toContain('multipart/form-data');
        expect(body.contentType).toContain('boundary=');
        expect(body.body).toEqual({ name: 'Ada', file: 'file body' });
    });

    it('sends URLSearchParams as-is', async () => {
        const app = createTestApp(echoApp());
        const params = new URLSearchParams({ name: 'Ada' });
        const res = await app.post('/api/echo', params);
        const body = (await res.json()) as {
            contentType: string;
            body: { name: string };
        };
        expect(body.contentType).toContain(
            'application/x-www-form-urlencoded'
        );
        expect(body.body).toEqual({ name: 'Ada' });
    });

    it('supports put, patch and delete with bodies', async () => {
        const app = createTestApp(echoApp());
        for (const method of ['put', 'patch', 'delete'] as const) {
            const res = await app[method]('/api/echo', { method });
            const body = (await res.json()) as {
                method: string;
                body: unknown;
            };
            expect(body.method).toBe(method.toUpperCase());
            expect(body.body).toEqual({ method });
        }
    });

    it('runs schema validation on JSON bodies', async () => {
        const app = createTestApp(echoApp());
        const ok = await app.post('/api/users', { name: 'Ada' });
        expect(ok.status).toBe(201);
        expect(await ok.json()).toEqual({ id: 1, name: 'Ada' });

        const bad = await app.post('/api/users', { name: '' });
        expect(bad.status).toBe(422);
    });

    it('passes init through request()', async () => {
        const app = createTestApp(echoApp());
        const res = await app.request('/api/echo', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ via: 'request' }),
        });
        expect(await res.json()).toEqual({
            method: 'POST',
            contentType: 'application/json',
            body: { via: 'request' },
        });
    });

    it('reads JSON with app.json<T>(response) and app.json<T>(path)', async () => {
        const app = createTestApp(echoApp());
        const res = await app.get('/api/health');
        const fromResponse = await app.json<{ ok: boolean }>(res);
        expect(fromResponse).toEqual({ ok: true });

        const fromPath = await app.json<{ ok: boolean }>('/api/health');
        expect(fromPath).toEqual({ ok: true });
    });

    it('accepts a promise of a Burger and prepares fetchHandler once', async () => {
        const burger = echoApp();
        const spy = spyOn(burger, 'fetchHandler');
        try {
            const app = createTestApp(
                Promise.resolve(burger).then((value) => value)
            );
            const first = await app.get('/api/health');
            const second = await app.get('/api/health');
            expect(first.status).toBe(200);
            expect(second.status).toBe(200);
            expect(spy).toHaveBeenCalledTimes(1);
        } finally {
            spy.mockRestore();
        }
    });

    it('sends class instances as JSON', async () => {
        class User {
            name = 'Ada';
        }
        const app = createTestApp(
            new Burger({
                apiRoutes: [
                    {
                        path: '/x',
                        handlers: {
                            POST: async (ctx) => Response.json(await ctx.json()),
                        },
                    },
                ],
            })
        );
        const res = await app.post('/x', new User());
        expect(await res.json()).toEqual({ name: 'Ada' });
    });

    it('works with file-based routes and apiDir', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'burger-test-app-'));
        try {
            const routeDir = join(dir, 'api', 'hello');
            mkdirSync(routeDir, { recursive: true });
            writeFileSync(
                join(routeDir, 'route.ts'),
                [
                    'export async function GET(ctx) {',
                    '    return Response.json({ hello: ctx.query.name ?? "world" });',
                    '}',
                ].join('\n')
            );
            const app = createTestApp(new Burger({ apiDir: join(dir, 'api') }));
            const res = await app.get('/api/hello?name=Ada');
            expect(res.status).toBe(200);
            expect(await res.json()).toEqual({ hello: 'Ada' });
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
