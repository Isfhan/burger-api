/**
 * IP filter hook: IPv4/IPv6 rules, CIDR matching, mapped addresses,
 * fail-closed unknown IPs, startup validation and proxy behavior.
 */
import { describe, it, expect } from 'bun:test';
import { Burger, HTTPError, setRequestIP } from '../../src/index';
import type { ErrorHook, Hook } from '../../src/index';
import { ipFilter } from '../../../../ecosystem/hooks/ip-filter/ip-filter';

type Run = (path?: string, init?: RequestInit) => Promise<Response>;

async function makeApp(
    onRequest: Hook[],
    ip?: string,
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
                    POST: () => Response.json({ ok: true }),
                },
                openapi: {},
            },
        ],
    });
    const handler = await burger.fetchHandler();
    return (path = '/api', init) => {
        const request = new Request(`http://localhost${path}`, init);
        if (ip !== undefined) {
            setRequestIP(request, ip);
        }
        return handler(request);
    };
}

describe('ip-filter', () => {
    it('ignores the zone of a link-local address', async () => {
        const rules = [ipFilter({ allow: 'fe80::/10' })];
        const linkLocal = await makeApp(rules, 'fe80::1%eth0');
        expect((await linkLocal()).status).toBe(200);
        const other = await makeApp(rules, '2001:db8::1%eth0');
        expect((await other()).status).toBe(403);
    });

    it('allows and rejects single IPv4 addresses', async () => {
        const allow = await makeApp(
            [ipFilter({ allow: ['192.0.2.10'] })],
            '192.0.2.10'
        );
        expect((await allow()).status).toBe(200);

        const blocked = await makeApp(
            [ipFilter({ allow: ['192.0.2.10'] })],
            '192.0.2.11'
        );
        expect((await blocked()).status).toBe(403);

        const deny = await makeApp(
            [ipFilter({ deny: ['192.0.2.10'] })],
            '192.0.2.10'
        );
        expect((await deny()).status).toBe(403);

        const other = await makeApp(
            [ipFilter({ deny: ['192.0.2.10'] })],
            '192.0.2.11'
        );
        expect((await other()).status).toBe(200);
    });

    it('supports IPv4 CIDR ranges and boundaries', async () => {
        const run = await makeApp(
            [ipFilter({ allow: ['10.0.0.0/8'] })],
            '10.1.2.3'
        );
        expect((await run()).status).toBe(200);

        const high = await makeApp(
            [ipFilter({ allow: ['10.0.0.0/8'] })],
            '10.255.255.255'
        );
        expect((await high()).status).toBe(200);

        const lowOutside = await makeApp(
            [ipFilter({ allow: ['10.0.0.0/8'] })],
            '9.255.255.255'
        );
        expect((await lowOutside()).status).toBe(403);

        const highOutside = await makeApp(
            [ipFilter({ allow: ['10.0.0.0/8'] })],
            '11.0.0.0'
        );
        expect((await highOutside()).status).toBe(403);
    });

    it('accepts a single rule string as well as an array', async () => {
        const run = await makeApp(
            [ipFilter({ allow: '198.51.100.0/24' })],
            '198.51.100.7'
        );
        expect((await run()).status).toBe(200);
    });

    it('supports IPv6 addresses and :: compression', async () => {
        const single = await makeApp(
            [ipFilter({ allow: ['2001:db8::1'] })],
            '2001:0db8:0000:0000:0000:0000:0000:0001'
        );
        expect((await single()).status).toBe(200);

        const other = await makeApp(
            [ipFilter({ allow: ['2001:db8::1'] })],
            '2001:db8::2'
        );
        expect((await other()).status).toBe(403);

        const loopback = await makeApp(
            [ipFilter({ allow: ['::1'] })],
            '0:0:0:0:0:0:0:1'
        );
        expect((await loopback()).status).toBe(200);

        const unspecified = await makeApp(
            [ipFilter({ allow: ['::'] })],
            '0:0:0:0:0:0:0:0'
        );
        expect((await unspecified()).status).toBe(200);
    });

    it('supports IPv6 CIDR ranges', async () => {
        const run = await makeApp(
            [ipFilter({ allow: ['2001:db8::/32'] })],
            '2001:0db8:ffff::1'
        );
        expect((await run()).status).toBe(200);

        const outside = await makeApp(
            [ipFilter({ allow: ['2001:db8::/32'] })],
            '2001:db9::1'
        );
        expect((await outside()).status).toBe(403);
    });

    it('normalizes IPv4-mapped IPv6 addresses to IPv4', async () => {
        const mappedRequest = await makeApp(
            [ipFilter({ allow: ['1.2.3.4'] })],
            '::ffff:1.2.3.4'
        );
        expect((await mappedRequest()).status).toBe(200);

        const mappedDeny = await makeApp(
            [ipFilter({ deny: ['1.2.3.4'] })],
            '::ffff:1.2.3.4'
        );
        expect((await mappedDeny()).status).toBe(403);

        const mappedRule = await makeApp(
            [ipFilter({ allow: ['::ffff:1.2.3.4'] })],
            '1.2.3.4'
        );
        expect((await mappedRule()).status).toBe(200);

        const mappedCidrRule = await makeApp(
            [ipFilter({ allow: ['::ffff:1.2.3.0/120'] })],
            '1.2.3.99'
        );
        expect((await mappedCidrRule()).status).toBe(200);

        const mappedCidrOutside = await makeApp(
            [ipFilter({ allow: ['::ffff:1.2.3.0/120'] })],
            '1.2.4.1'
        );
        expect((await mappedCidrOutside()).status).toBe(403);

        const ipv4CidrOverMapped = await makeApp(
            [ipFilter({ allow: ['1.2.3.0/24'] })],
            '::ffff:1.2.3.99'
        );
        expect((await ipv4CidrOverMapped()).status).toBe(200);

        const hexMapped = await makeApp(
            [ipFilter({ allow: ['::ffff:7f00:1'] })],
            '127.0.0.1'
        );
        expect((await hexMapped()).status).toBe(200);
    });

    it('lets deny win over allow, including across mapped forms', async () => {
        const run = await makeApp(
            [
                ipFilter({
                    allow: ['10.0.0.0/8'],
                    deny: ['10.0.0.5', '10.0.1.0/24'],
                }),
            ],
            '10.0.0.5'
        );
        expect((await run()).status).toBe(403);

        const deniedRange = await makeApp(
            [
                ipFilter({
                    allow: ['10.0.0.0/8'],
                    deny: ['10.0.0.5', '10.0.1.0/24'],
                }),
            ],
            '10.0.1.99'
        );
        expect((await deniedRange()).status).toBe(403);

        const allowed = await makeApp(
            [
                ipFilter({
                    allow: ['10.0.0.0/8'],
                    deny: ['10.0.0.5', '10.0.1.0/24'],
                }),
            ],
            '10.0.0.6'
        );
        expect((await allowed()).status).toBe(200);

        const mappedDeny = await makeApp(
            [
                ipFilter({
                    allow: ['1.2.3.4'],
                    deny: ['::ffff:1.2.3.4'],
                }),
            ],
            '::ffff:1.2.3.4'
        );
        expect((await mappedDeny()).status).toBe(403);
    });

    it('rejects everything else when allow is set', async () => {
        const run = await makeApp(
            [ipFilter({ allow: ['192.168.1.0/24'] })],
            '203.0.113.5'
        );
        expect((await run()).status).toBe(403);
    });

    it('fails closed on an unknown IP when allow is set', async () => {
        const run = await makeApp([ipFilter({ allow: ['1.2.3.4'] })]);
        expect((await run()).status).toBe(403);

        const invalidIp = await makeApp([
            ipFilter({
                allow: ['1.2.3.4'],
                getIp: () => 'not-an-ip',
            }),
        ]);
        expect((await invalidIp()).status).toBe(403);
    });

    it('fails closed on an unknown IP when only deny is set', async () => {
        const unknown = await makeApp([
            ipFilter({ deny: ['10.0.0.0/8'] }),
        ]);
        expect((await unknown()).status).toBe(403);

        const allowed = await makeApp(
            [ipFilter({ deny: ['10.0.0.0/8'] })],
            '192.0.2.1'
        );
        expect((await allowed()).status).toBe(200);

        const denied = await makeApp(
            [ipFilter({ deny: ['10.0.0.0/8'] })],
            '10.1.2.3'
        );
        expect((await denied()).status).toBe(403);
    });

    it('lets all requests pass when neither allow nor deny is set', async () => {
        const unknown = await makeApp([ipFilter()]);
        expect((await unknown()).status).toBe(200);

        const known = await makeApp([ipFilter()], '1.2.3.4');
        expect((await known()).status).toBe(200);
    });

    it('keeps IPv4 and IPv6 rules in their own address family', async () => {
        const ipv4Only = await makeApp(
            [ipFilter({ allow: ['0.0.0.0/0'] })],
            '203.0.113.1'
        );
        expect((await ipv4Only()).status).toBe(200);

        const ipv6WithIpv4Rule = await makeApp(
            [ipFilter({ allow: ['0.0.0.0/0'] })],
            '2001:db8::1'
        );
        expect((await ipv6WithIpv4Rule()).status).toBe(403);

        const ipv6Only = await makeApp(
            [ipFilter({ allow: ['::/0'] })],
            '2001:db8::1'
        );
        expect((await ipv6Only()).status).toBe(200);

        const ipv4WithIpv6Rule = await makeApp(
            [ipFilter({ allow: ['::/0'] })],
            '203.0.113.1'
        );
        expect((await ipv4WithIpv6Rule()).status).toBe(403);
    });

    it('uses ctx.ip by default and never reads X-Forwarded-For', async () => {
        const allowed = await makeApp(
            [ipFilter({ allow: ['203.0.113.7'] })],
            '198.51.100.1'
        );
        expect(
            (
                await allowed('/api', {
                    headers: { 'X-Forwarded-For': '203.0.113.7' },
                })
            ).status
        ).toBe(403);

        const denied = await makeApp(
            [ipFilter({ deny: ['203.0.113.7'] })],
            '198.51.100.1'
        );
        expect(
            (
                await denied('/api', {
                    headers: { 'X-Forwarded-For': '203.0.113.7' },
                })
            ).status
        ).toBe(200);
    });

    it('uses getIp when provided', async () => {
        const run = await makeApp(
            [
                ipFilter({
                    allow: ['203.0.113.7'],
                    getIp: (ctx) =>
                        ctx.headers
                            .get('X-Forwarded-For')
                            ?.split(',')[0]
                            ?.trim(),
                }),
            ],
            '10.0.0.1'
        );
        expect(
            (
                await run('/api', {
                    headers: { 'X-Forwarded-For': '203.0.113.7, 10.0.0.2' },
                })
            ).status
        ).toBe(200);
        expect(
            (
                await run('/api', {
                    headers: { 'X-Forwarded-For': '198.51.100.9' },
                })
            ).status
        ).toBe(403);
    });

    it('compiles rules once at startup', async () => {
        const allow = ['10.0.0.0/8'];
        const hook = ipFilter({ allow });
        // Mutating the caller's array after startup must not change the hook.
        allow[0] = '0.0.0.0/0';
        const run = await makeApp([hook], '192.168.1.1');
        expect((await run()).status).toBe(403);
    });

    it('throws at startup for invalid rules', () => {
        const invalid = [
            '',
            '   ',
            '1.2.3',
            '1.2.3.4.5',
            '256.0.0.1',
            '01.2.3.4',
            '1.2.3.4/33',
            '1.2.3.4/-1',
            '1.2.3.4/abc',
            '1.2.3.4/',
            '1.2.3.4/24/1',
            '2001:db8::/129',
            '2001:db8:::1',
            '::1::2',
            'gggg::1',
            '1:2:3:4:5:6:7',
            '1:2:3:4:5:6:7:8:9',
            '::ffff:999.1.1.1',
            ':::',
        ];
        for (const option of ['allow', 'deny'] as const) {
            for (const rule of invalid) {
                expect(
                    () =>
                        ipFilter({
                            [option]: [rule],
                        }),
                    `${option}: ${rule}`
                ).toThrow(/\[burger-api\]/);
            }
        }

        expect(() =>
            ipFilter({ allow: 123 as unknown as string[] })
        ).toThrow(/\[burger-api\]/);
        expect(() =>
            ipFilter({ allow: [123 as unknown as string] })
        ).toThrow(/\[burger-api\]/);
        expect(() =>
            ipFilter({ allow: ['10.0.0.0/33'] })
        ).toThrow(/10\.0\.0\.0\/33/);
    });

    it('rejects with an HTTPError 403 through the normal error path', async () => {
        const run = await makeApp([ipFilter({ deny: ['1.2.3.4'] })], '1.2.3.4');
        const res = await run();
        expect(res.status).toBe(403);
        expect(res.headers.get('content-type')).toContain(
            'application/problem+json'
        );

        let captured: unknown;
        const handled = await makeApp(
            [ipFilter({ deny: ['1.2.3.4'] })],
            '1.2.3.4',
            (error) => {
                captured = error;
                return Response.json({ handled: true }, { status: 403 });
            }
        );
        const custom = await handled();
        expect(captured).toBeInstanceOf(HTTPError);
        expect((captured as HTTPError).status).toBe(403);
        expect(await custom.json()).toEqual({ handled: true });
    });
});
