/**
 * CSRF hook: safe methods, fetch metadata, Origin matching, cookie rules,
 * content types, error path and proxy behavior.
 */
import { describe, it, expect } from 'bun:test';
import { Burger, HTTPError } from '../../src/index';
import type { ErrorHook, Hook } from '../../src/index';
import { csrf } from '../../../../ecosystem/hooks/csrf/csrf';

type Run = (path?: string, init?: RequestInit) => Promise<Response>;

async function makeApp(
    onRequest: Hook[],
    onError?: ErrorHook
): Promise<Run> {
    const burger = new Burger({
        globalHooks: {
            onRequest,
            ...(onError ? { onError } : {}),
        },
        apiRoutes: [
            {
                path: '/api',
                handlers: {
                    GET: () => Response.json({ ok: true }),
                    HEAD: () => new Response(null, { status: 200 }),
                    OPTIONS: () => new Response(null, { status: 204 }),
                    POST: () => Response.json({ ok: true }),
                    PUT: () => Response.json({ ok: true }),
                    PATCH: () => Response.json({ ok: true }),
                    DELETE: () => Response.json({ ok: true }),
                },
                openapi: {},
            },
            {
                path: '/api/webhook',
                handlers: {
                    POST: () => Response.json({ ok: true }),
                },
                openapi: {},
            },
        ],
    });
    const handler = await burger.fetchHandler();
    return (path = '/api', init) =>
        handler(new Request(`http://localhost${path}`, init));
}

const post = (headers: Record<string, string> = {}, body = '{}') => ({
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
});

describe('csrf', () => {
    it('lets GET, HEAD and OPTIONS pass even with cookies', async () => {
        const run = await makeApp([csrf()]);
        expect(
            (
                await run('/api', {
                    method: 'GET',
                    headers: { Cookie: 'session=abc' },
                })
            ).status
        ).toBe(200);
        expect(
            (
                await run('/api', {
                    method: 'HEAD',
                    headers: { Cookie: 'session=abc' },
                })
            ).status
        ).toBe(200);
        expect(
            (
                await run('/api', {
                    method: 'OPTIONS',
                    headers: { Cookie: 'session=abc' },
                })
            ).status
        ).toBe(204);
    });

    it('allows same-origin and none Sec-Fetch-Site values', async () => {
        const run = await makeApp([csrf()]);
        expect(
            (
                await run(
                    '/api',
                    post({ 'Sec-Fetch-Site': 'same-origin' })
                )
            ).status
        ).toBe(200);
        expect(
            (await run('/api', post({ 'Sec-Fetch-Site': 'none' }))).status
        ).toBe(200);
        expect(
            (
                await run(
                    '/api',
                    post({ 'Sec-Fetch-Site': ' Same-Origin ' })
                )
            ).status
        ).toBe(200);
    });

    it('rejects cross-site and same-site requests', async () => {
        const run = await makeApp([csrf()]);
        expect(
            (
                await run(
                    '/api',
                    post({ 'Sec-Fetch-Site': 'cross-site' })
                )
            ).status
        ).toBe(403);
        expect(
            (
                await run(
                    '/api',
                    post({ 'Sec-Fetch-Site': 'same-site' })
                )
            ).status
        ).toBe(403);
    });

    it('rejects cross-site with a non-matching Origin', async () => {
        const run = await makeApp([csrf()]);
        const res = await run(
            '/api',
            post({
                'Sec-Fetch-Site': 'cross-site',
                Origin: 'https://evil.example',
            })
        );
        expect(res.status).toBe(403);
    });

    it('matches Origin against the request origin', async () => {
        const run = await makeApp([csrf()]);
        expect(
            (await run('/api', post({ Origin: 'http://localhost' }))).status
        ).toBe(200);
        expect(
            (
                await run(
                    '/api',
                    post({ Origin: 'http://localhost:4000' })
                )
            ).status
        ).toBe(403);
        expect(
            (await run('/api', post({ Origin: 'https://localhost' }))).status
        ).toBe(403);
        expect(
            (await run('/api', post({ Origin: 'http://evil.example' }))).status
        ).toBe(403);
    });

    it('a cross-site request cannot pass with the http origin of the site', async () => {
        // Behind a TLS proxy the app sees http://localhost, while the real
        // site is https: an attacker can serve the http version.
        const run = await makeApp([csrf()]);
        for (const site of ['cross-site', 'same-site']) {
            const res = await run(
                '/api',
                post({ Origin: 'http://localhost', 'Sec-Fetch-Site': site })
            );
            expect(res.status).toBe(403);
        }
    });

    it('rejects Origin: null, even with Sec-Fetch-Site: same-origin', async () => {
        const run = await makeApp([csrf()]);
        expect(
            (await run('/api', post({ Origin: 'null' }))).status
        ).toBe(403);
        expect(
            (await run('/api', post({ Origin: 'NULL' }))).status
        ).toBe(403);
        expect(
            (
                await run(
                    '/api',
                    post({
                        Origin: 'null',
                        'Sec-Fetch-Site': 'same-origin',
                    })
                )
            ).status
        ).toBe(403);
        // Safe methods still pass.
        expect(
            (
                await run('/api', {
                    method: 'GET',
                    headers: { Origin: 'null' },
                })
            ).status
        ).toBe(200);
    });

    it('rejects empty and malformed Origin headers', async () => {
        const run = await makeApp([csrf()]);
        expect((await run('/api', post({ Origin: '' }))).status).toBe(403);
        expect(
            (await run('/api', post({ Origin: 'not a url' }))).status
        ).toBe(403);
        expect(
            (
                await run(
                    '/api',
                    post({ Origin: 'http://localhost/path' })
                )
            ).status
        ).toBe(403);
    });

    it('accepts a configured origin string and rejects lookalikes', async () => {
        const run = await makeApp([
            csrf({ origin: 'https://app.example.com' }),
        ]);
        expect(
            (
                await run(
                    '/api',
                    post({ Origin: 'https://app.example.com' })
                )
            ).status
        ).toBe(200);
        expect(
            (
                await run(
                    '/api',
                    post({ Origin: 'https://APP.example.com:443' })
                )
            ).status
        ).toBe(200);
        expect(
            (
                await run(
                    '/api',
                    post({ Origin: 'https://app.example.com.evil.com' })
                )
            ).status
        ).toBe(403);
        expect(
            (
                await run(
                    '/api',
                    post({ Origin: 'http://app.example.com' })
                )
            ).status
        ).toBe(403);
        expect(
            (
                await run(
                    '/api',
                    post({ Origin: 'https://evil.example.com' })
                )
            ).status
        ).toBe(403);
    });

    it('accepts configured origin arrays', async () => {
        const run = await makeApp([
            csrf({
                origin: [
                    'https://a.example.com',
                    'https://b.example.com',
                ],
            }),
        ]);
        for (const origin of [
            'https://a.example.com',
            'https://b.example.com',
        ]) {
            expect((await run('/api', post({ Origin: origin }))).status).toBe(
                200
            );
        }
        expect(
            (await run('/api', post({ Origin: 'https://c.example.com' })))
                .status
        ).toBe(403);
    });

    it('accepts listed origins when Sec-Fetch-Site is cross-site or same-site', async () => {
        const run = await makeApp([
            csrf({ origin: ['https://app.example.com'] }),
        ]);
        for (const site of ['cross-site', 'same-site']) {
            expect(
                (
                    await run(
                        '/api',
                        post({
                            'Sec-Fetch-Site': site,
                            Origin: 'https://app.example.com',
                        })
                    )
                ).status
            ).toBe(200);
        }
        expect(
            (
                await run(
                    '/api',
                    post({
                        'Sec-Fetch-Site': 'cross-site',
                        Origin: 'https://evil.example.com',
                    })
                )
            ).status
        ).toBe(403);
    });

    it('calls a custom origin function with the origin and context', async () => {
        const seen: { origin: string; method: string }[] = [];
        const run = await makeApp([
            csrf({
                origin: (origin, ctx) => {
                    seen.push({ origin, method: ctx.method });
                    return origin === 'https://allowed.example.com';
                },
            }),
        ]);
        expect(
            (
                await run(
                    '/api',
                    post({ Origin: 'https://allowed.example.com' })
                )
            ).status
        ).toBe(200);
        expect(
            (
                await run(
                    '/api',
                    post({ Origin: 'https://denied.example.com' })
                )
            ).status
        ).toBe(403);
        expect(seen[0]).toEqual({
            origin: 'https://allowed.example.com',
            method: 'POST',
        });
    });

    it('fails closed when a custom origin function throws', async () => {
        const run = await makeApp([
            csrf({
                origin: () => {
                    throw new Error('lookup failed');
                },
            }),
        ]);
        expect(
            (
                await run(
                    '/api',
                    post({ Origin: 'https://allowed.example.com' })
                )
            ).status
        ).toBe(403);
    });

    it('rejects invalid origin configuration at startup', () => {
        expect(() => csrf({ origin: 'not a url' })).toThrow(/\[burger-api\]/);
        expect(() => csrf({ origin: 'https://example.com/path' })).toThrow(
            /\[burger-api\]/
        );
        expect(() => csrf({ origin: ['https://ok.example.com', 'null'] }))
            .toThrow(/\[burger-api\]/);
        expect(() =>
            csrf({ origin: 42 as unknown as string })
        ).toThrow(/\[burger-api\]/);
    });

    it('allows requests with neither header only when there is no Cookie header', async () => {
        const run = await makeApp([csrf()]);
        expect((await run('/api', post())).status).toBe(200);
        expect(
            (
                await run(
                    '/api',
                    post({ Cookie: 'session=abc' })
                )
            ).status
        ).toBe(403);
        // An empty Cookie header is still a Cookie header.
        expect(
            (await run('/api', post({ Cookie: '' }))).status
        ).toBe(403);
    });

    it('protects every content type', async () => {
        const run = await makeApp([csrf()]);
        const types = [
            'application/json',
            'application/x-www-form-urlencoded',
            'text/plain',
            'multipart/form-data; boundary=abc',
            'application/octet-stream',
        ];
        for (const contentType of types) {
            const init = (headers: Record<string, string>): RequestInit => ({
                method: 'POST',
                headers: { 'content-type': contentType, ...headers },
                body: 'data',
            });
            expect(
                (await run('/api', init({ Origin: 'https://evil.example' })))
                    .status
            ).toBe(403);
            expect(
                (await run('/api', init({ Cookie: 'session=abc' }))).status
            ).toBe(403);
            expect(
                (
                    await run(
                        '/api',
                        init({ Origin: 'http://localhost' })
                    )
                ).status
            ).toBe(200);
        }
    });

    it('skips requests matched by the skip option', async () => {
        const run = await makeApp([
            csrf({
                skip: (ctx) => new URL(ctx.url).pathname === '/api/webhook',
            }),
        ]);
        expect(
            (
                await run(
                    '/api/webhook',
                    post({ Cookie: 'session=abc' })
                )
            ).status
        ).toBe(200);
        expect(
            (await run('/api', post({ Cookie: 'session=abc' }))).status
        ).toBe(403);
    });

    it('throws an HTTPError 403 through the normal error path', async () => {
        const run = await makeApp([csrf()]);
        const res = await run('/api', post({ Cookie: 'session=abc' }));
        expect(res.status).toBe(403);
        expect(res.headers.get('content-type')).toContain(
            'application/problem+json'
        );
        const body = (await res.json()) as { status: number; detail: string };
        expect(body.status).toBe(403);
        expect(body.detail).toContain('CSRF');

        let captured: unknown;
        const handled = await makeApp(
            [csrf()],
            (error) => {
                captured = error;
                return Response.json(
                    { handled: true },
                    { status: 403 }
                );
            }
        );
        const custom = await handled(
            '/api',
            post({ Origin: 'https://evil.example' })
        );
        expect(captured).toBeInstanceOf(HTTPError);
        expect((captured as HTTPError).status).toBe(403);
        expect(await custom.json()).toEqual({ handled: true });
    });

    it('does not trust forwarded headers behind a TLS proxy', async () => {
        const forwarded = post({
            Origin: 'https://public.example.com',
            'X-Forwarded-Proto': 'https',
            'X-Forwarded-Host': 'public.example.com',
        });

        const defaultRun = await makeApp([csrf()]);
        expect((await defaultRun('/api', forwarded)).status).toBe(403);

        const configuredRun = await makeApp([
            csrf({ origin: 'https://public.example.com' }),
        ]);
        expect((await configuredRun('/api', forwarded)).status).toBe(200);
    });
});
