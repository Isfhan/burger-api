/**
 * Webhook signature hook: Stripe, GitHub, Slack, Standard Webhooks, custom
 * verifiers, secret rotation, timestamp tolerance, raw bytes and startup
 * validation.
 */
import { describe, it, expect } from 'bun:test';
import { z } from 'zod';
import { Burger } from '../../src/index';
import type { Hook } from '../../src/index';
import { webhookSignature } from '../../../../ecosystem/hooks/webhook-signature/webhook-signature';

type Run = (path?: string, init?: RequestInit) => Promise<Response>;

interface AppOptions {
    hooks: Hook[];
    schema?: Record<string, unknown>;
    handler?: (ctx: { arrayBuffer(): Promise<ArrayBuffer>; text(): Promise<string> }) => Promise<Response> | Response;
}

async function makeApp(input: AppOptions | Hook[]): Promise<Run> {
    const options: AppOptions = Array.isArray(input) ? { hooks: input } : input;
    const burger = new Burger({
        globalHooks: { beforeRoute: options.hooks },
        apiRoutes: [
            {
                path: '/api/webhook',
                handlers: {
                    POST:
                        options.handler ??
                        (() => Response.json({ ok: true })),
                },
                schema: options.schema,
            },
        ],
    });
    const fetch = await burger.fetchHandler();
    return (path = '/api/webhook', init) =>
        fetch(new Request(`http://localhost${path}`, init));
}

const encoder = new TextEncoder();

async function hmac(
    secret: string | Uint8Array,
    data: string | Uint8Array
): Promise<Uint8Array> {
    const keyBytes = typeof secret === 'string' ? encoder.encode(secret) : secret;
    const key = await crypto.subtle.importKey(
        'raw',
        (typeof secret === 'string'
            ? encoder.encode(secret)
            : secret) as unknown as BufferSource,
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign']
    );
    const bytes = typeof data === 'string' ? encoder.encode(data) : data;
    return new Uint8Array(
        await crypto.subtle.sign(
            'HMAC',
            key,
            bytes as unknown as BufferSource
        )
    );
}

function toHex(bytes: Uint8Array): string {
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function toBase64(bytes: Uint8Array): string {
    return btoa(String.fromCharCode(...bytes));
}

function post(body: string | Uint8Array, headers: Record<string, string>): RequestInit {
    return {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: body as BodyInit,
    };
}

describe('webhook-signature', () => {
    it('verifies the published GitHub vector', async () => {
        const run = await makeApp([
            webhookSignature({
                provider: 'github',
                secret: "It's a Secret to Everybody",
            }),
        ]);
        const res = await run(
            '/api/webhook',
            post('Hello, World!', {
                'X-Hub-Signature-256':
                    'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17',
            })
        );
        expect(res.status).toBe(200);
    });

    it('rejects GitHub bad prefixes and tampered bodies with one message', async () => {
        const run = await makeApp([
            webhookSignature({ provider: 'github', secret: 'secret' }),
        ]);
        const sig = toHex(await hmac('secret', '{"ok":true}'));
        const good = await run(
            '/api/webhook',
            post('{"ok":true}', { 'X-Hub-Signature-256': `sha256=${sig}` })
        );
        expect(good.status).toBe(200);

        const wrongPrefix = await run(
            '/api/webhook',
            post('{"ok":true}', { 'X-Hub-Signature-256': `sha1=${sig}` })
        );
        const tampered = await run(
            '/api/webhook',
            post('{"ok":false}', { 'X-Hub-Signature-256': `sha256=${sig}` })
        );
        const missing = await run('/api/webhook', post('{"ok":true}', {}));
        expect(wrongPrefix.status).toBe(401);
        expect(tampered.status).toBe(401);
        expect(missing.status).toBe(401);
        const wrongDetail = ((await wrongPrefix.json()) as { detail: string }).detail;
        const tamperedDetail = ((await tampered.json()) as { detail: string }).detail;
        const missingDetail = ((await missing.json()) as { detail: string }).detail;
        expect(wrongDetail).toBe('Webhook signature verification failed');
        expect(tamperedDetail).toBe(wrongDetail);
        expect(missingDetail).toBe(wrongDetail);
    });

    it('verifies Stripe signatures, multiple v1 values and secret rotation', async () => {
        const payload = '{"id":"evt_1","type":"paid"}';
        const timestamp = Math.floor(Date.now() / 1000).toString();
        const current = 'whsec_current';
        const old = 'whsec_old';
        const currentSig = toHex(await hmac(current, `${timestamp}.${payload}`));
        const oldSig = toHex(await hmac(old, `${timestamp}.${payload}`));

        const run = await makeApp([
            webhookSignature({
                provider: 'stripe',
                secret: [current, old],
            }),
        ]);

        const both = await run(
            '/api/webhook',
            post(payload, {
                'Stripe-Signature': `t=${timestamp},v1=deadbeef,v1=${currentSig},secret=ignored`,
            })
        );
        expect(both.status).toBe(200);

        const rotated = await run(
            '/api/webhook',
            post(payload, {
                'Stripe-Signature': `t=${timestamp},v1=${oldSig}`,
            })
        );
        expect(rotated.status).toBe(200);

        const wrong = await run(
            '/api/webhook',
            post(payload, {
                'Stripe-Signature': `t=${timestamp},v1=${oldSig.replace(/.$/, (last) => (last === '0' ? '1' : '0'))}`,
            })
        );
        expect(wrong.status).toBe(401);
    });

    it('rejects old and far-future Stripe timestamps', async () => {
        const payload = '{}';
        const secret = 'whsec_test';
        const run = await makeApp([
            webhookSignature({ provider: 'stripe', secret, tolerance: 300 }),
        ]);
        const now = Math.floor(Date.now() / 1000);

        for (const timestamp of [now - 301, now + 301]) {
            const sig = toHex(await hmac(secret, `${timestamp}.${payload}`));
            const res = await run(
                '/api/webhook',
                post(payload, {
                    'Stripe-Signature': `t=${timestamp},v1=${sig}`,
                })
            );
            expect(res.status).toBe(401);
        }

        const validTimestamp = now - 300;
        const validSig = toHex(await hmac(secret, `${validTimestamp}.${payload}`));
        const ok = await run(
            '/api/webhook',
            post(payload, {
                'Stripe-Signature': `t=${validTimestamp},v1=${validSig}`,
            })
        );
        expect(ok.status).toBe(200);
    });

    it('verifies the published Slack vector and its timestamp window', async () => {
        const secret = '8f742231b10e8888abcd99yyyzzz85a5';
        const timestamp = '1531420618';
        const body =
            'token=xyzz0WbapA4vBCDEFasx0q6G&team_id=T1DC2JH3J&team_domain=testteamnow&channel_id=G8PSS9T3V&channel_name=foobar&user_id=U2CERLKJA&user_name=roadrunner&command=%2Fwebhook-collect&text=&response_url=https%3A%2F%2Fhooks.slack.com%2Fcommands%2FT1DC2JH3J%2F397700885554%2F96rGlfmibIGlgcZRskXaIFfN&trigger_id=398738663015.47445629121.803a0bc887a14d10d2c447fce8b6703c';
        const signature =
            'v0=a2114d57b48eac39b9ad189dd8316235a7b4a8d21a10bd27519666489c69b503';

        const run = await makeApp([
            webhookSignature({
                provider: 'slack',
                secret,
                tolerance: 10_000_000_000,
            }),
        ]);
        const res = await run(
            '/api/webhook',
            post(body, {
                'X-Slack-Request-Timestamp': timestamp,
                'X-Slack-Signature': signature,
            })
        );
        expect(res.status).toBe(200);

        const strict = await makeApp([
            webhookSignature({ provider: 'slack', secret }),
        ]);
        const old = await strict(
            '/api/webhook',
            post(body, {
                'X-Slack-Request-Timestamp': timestamp,
                'X-Slack-Signature': signature,
            })
        );
        expect(old.status).toBe(401);

        const now = Math.floor(Date.now() / 1000).toString();
        const bodyBytes = encoder.encode('hello=world');
        const goodSig = toHex(
            await hmac(secret, new Uint8Array([...encoder.encode(`v0:${now}:`), ...bodyBytes]))
        );
        const fresh = await strict(
            '/api/webhook',
            post(bodyBytes, {
                'X-Slack-Request-Timestamp': now,
                'X-Slack-Signature': `v0=${goodSig}`,
            })
        );
        expect(fresh.status).toBe(200);
    });

    it('verifies Standard Webhooks, base64 secrets and multiple v1 signatures', async () => {
        const secretText = 'MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
        const secretBytes = new Uint8Array(Buffer.from(secretText, 'base64'));
        const id = 'msg_2KWPBgLlAfxdpx2AI54pPJ85f4W';
        const timestamp = Math.floor(Date.now() / 1000).toString();
        const payload = '{"type":"example.event","data":{"foo":"bar"}}';
        const sig = toBase64(
            await hmac(secretBytes, `${id}.${timestamp}.${payload}`)
        );

        const run = await makeApp([
            webhookSignature({
                provider: 'standard',
                secret: `whsec_${secretText}`,
            }),
        ]);
        const res = await run(
            '/api/webhook',
            post(payload, {
                'webhook-id': id,
                'webhook-timestamp': timestamp,
                'webhook-signature': `v1,invalid== v2a,ignored== v1,${sig}`,
            })
        );
        expect(res.status).toBe(200);

        const expiredTs = String(Math.floor(Date.now() / 1000) - 301);
        const expiredSig = toBase64(
            await hmac(secretBytes, `${id}.${expiredTs}.${payload}`)
        );
        const expired = await run(
            '/api/webhook',
            post(payload, {
                'webhook-id': id,
                'webhook-timestamp': expiredTs,
                'webhook-signature': `v1,${expiredSig}`,
            })
        );
        expect(expired.status).toBe(401);
    });

    it('also accepts the published standard secret and vector at a fixed clock', async () => {
        const id = 'msg_2KWPBgLlAfxdpx2AI54pPJ85f4W';
        const timestamp = '1674087231';
        const payload = '{"type":"example.event","data":{"foo":"bar"}}';
        const signature = 'P9GdSGBXPFwRJ3owl1J9urhLiCOeHUgmoxEvDscBbY8=';
        const run = await makeApp([
            webhookSignature({
                provider: 'standard',
                secret: 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw',
                tolerance: 10_000_000_000,
            }),
        ]);
        const res = await run(
            '/api/webhook',
            post(payload, {
                'webhook-id': id,
                'webhook-timestamp': timestamp,
                'webhook-signature': `v1,${signature}`,
            })
        );
        expect(res.status).toBe(200);
    });

    it('supports custom verify functions with the exact raw bytes', async () => {
        const raw = new Uint8Array([0xff, 0x00, 0x80, 0x41, 0x42]);
        let received: Uint8Array | null = null;
        const run = await makeApp({
            hooks: [
                webhookSignature({
                    verify: (_ctx, rawBody) => {
                        received = rawBody;
                        return false;
                    },
                }),
            ],
            handler: async (ctx) =>
                Response.json({
                    length: (await ctx.arrayBuffer()).byteLength,
                }),
        });

        const rejected = await run('/api/webhook', post(raw, {}));
        expect(rejected.status).toBe(401);
        expect(Array.from(received!)).toEqual(Array.from(raw));

        const handled = await makeApp({
            hooks: [
                webhookSignature({
                    provider: {
                        verify: async (_ctx, rawBody) => {
                            received = rawBody;
                            return rawBody[0] === 0xff;
                        },
                    },
                }),
            ],
            handler: async (ctx) =>
                Response.json({
                    length: (await ctx.arrayBuffer()).byteLength,
                }),
        });
        const ok = await handled('/api/webhook', post(raw, {}));
        expect(ok.status).toBe(200);
        expect(await ok.json()).toEqual({ length: 5 });
        expect(Array.from(received!)).toEqual(Array.from(raw));
    });

    it('keeps the raw body for signatures when a body schema validates first', async () => {
        const secret = 'schema-secret';
        const body = '{\n  "ok": true\n}';
        const sig = toHex(await hmac(secret, body));
        const run = await makeApp({
            hooks: [webhookSignature({ provider: 'github', secret })],
            schema: { post: { body: z.object({ ok: z.boolean() }) } },
            handler: async (ctx) => Response.json({ raw: await ctx.text() }),
        });
        const res = await run(
            '/api/webhook',
            post(body, { 'X-Hub-Signature-256': `sha256=${sig}` })
        );
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ raw: body });
    });

    it('rejects invalid startup configuration and empty secrets', () => {
        expect(() =>
            webhookSignature({ provider: 'stripe', secret: '' })
        ).toThrow(/\[burger-api\]/);
        expect(() =>
            webhookSignature({ provider: 'stripe', secret: [] })
        ).toThrow(/\[burger-api\]/);
        expect(() =>
            webhookSignature({ provider: 'stripe', secret: ['ok', ''] })
        ).toThrow(/\[burger-api\]/);
        expect(() =>
            webhookSignature({ provider: 'unknown' as unknown as 'stripe', secret: 'x' })
        ).toThrow(/\[burger-api\]/);
        expect(() =>
            webhookSignature({ provider: 'github', secret: 'x', tolerance: -1 })
        ).toThrow(/\[burger-api\]/);
        expect(() =>
            webhookSignature({ verify: null as unknown as () => boolean })
        ).toThrow(/\[burger-api\]/);
    });

    it('throws HTTPError 401 via the normal onError path', async () => {
        const run = await makeApp([
            webhookSignature({ provider: 'github', secret: 'secret' }),
        ]);
        const res = await run('/api/webhook', post('{}', {}));
        expect(res.status).toBe(401);
        expect(res.headers.get('content-type')).toContain(
            'application/problem+json'
        );
        const body = (await res.json()) as { status: number; detail: string };
        expect(body.status).toBe(401);
        expect(body.detail).toBe('Webhook signature verification failed');
    });
});
