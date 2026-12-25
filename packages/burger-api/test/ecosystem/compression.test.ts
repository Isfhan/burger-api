/**
 * Compression hook: brotli/zstd/gzip/deflate round trips, runtime support
 * detection, Accept-Encoding q-values, wildcards, identity and skips.
 */
import { describe, it, expect } from 'bun:test';
import { Burger } from '../../src/index';
import type { Hook } from '../../src/index';
import { compress } from '../../../../ecosystem/hooks/compression/compression';

const payload = JSON.stringify({
    data: 'compressible response body '.repeat(400),
});

async function makeApp(
    onRequest: Hook[],
    handler: (ctx: { headers: Headers }) => Response = () =>
        new Response(payload, {
            headers: {
                'Content-Type': 'application/json',
                ETag: '"abc123"',
            },
        })
): Promise<(headers?: Record<string, string>) => Promise<Response>> {
    const burger = new Burger({
        globalHooks: { onRequest },
        apiRoutes: [
            {
                path: '/api',
                handlers: {
                    GET: () => handler({ headers: new Headers() }),
                },
            },
        ],
    });
    const fetch = await burger.fetchHandler();
    return (headers = {}) =>
        fetch(new Request('http://localhost/api', { headers }));
}

function decompressionFormat(encoding: string): string {
    if (encoding === 'br') return 'brotli';
    return encoding;
}

const FORMAT_NAMES: Record<string, string[]> = {
    zstd: ['zstd'],
    br: ['br', 'brotli'],
    gzip: ['gzip'],
    deflate: ['deflate'],
};

function runtimeSupports(encoding: string): boolean {
    for (const format of FORMAT_NAMES[encoding] ?? []) {
        try {
            new CompressionStream(format as CompressionFormat);
            return true;
        } catch {
            // Try the next runtime format name.
        }
    }
    return false;
}

describe('compression hook', () => {
    for (const encoding of ['br', 'zstd', 'gzip', 'deflate'] as const) {
        it(`round-trips ${encoding}`, async () => {
            if (!runtimeSupports(encoding)) {
                return;
            }
            const run = await makeApp([
                compress({ threshold: 1, encodings: [encoding] }),
            ]);
            const res = await run({
                'Accept-Encoding': encoding,
            });
            expect(res.status).toBe(200);
            expect(res.headers.get('Content-Encoding')).toBe(encoding);
            expect(res.headers.get('Vary')).toContain('Accept-Encoding');
            expect(res.headers.get('ETag')).toBe('"abc123"');
            expect(res.headers.get('Content-Length')).toBeNull();

            const compressed = await res.arrayBuffer();
            expect(compressed.byteLength).toBeLessThan(payload.length);

            const stream = new Response(compressed).body!.pipeThrough(
                new DecompressionStream(
                    decompressionFormat(encoding) as CompressionFormat
                )
            );
            expect(await new Response(stream).text()).toBe(payload);
        });
    }

    it('defaults to zstd, br, gzip, deflate in server preference order', async () => {
        const run = await makeApp([compress({ threshold: 1 })]);
        const expected = ['zstd', 'br', 'gzip', 'deflate'].find((name) =>
            runtimeSupports(name)
        )!;
        const res = await run({
            'Accept-Encoding': 'deflate, gzip, br, zstd',
        });
        expect(res.headers.get('Content-Encoding')).toBe(expected);
    });

    it('honors q-values and q=0', async () => {
        const run = await makeApp([
            compress({ threshold: 1, encodings: ['gzip', 'deflate'] }),
        ]);
        const disabled = await run({
            'Accept-Encoding': 'gzip;q=0, deflate;q=0.5',
        });
        expect(disabled.headers.get('Content-Encoding')).toBe('deflate');

        const weighted = await run({
            'Accept-Encoding': 'gzip;q=0.4, deflate;q=0.8',
        });
        expect(weighted.headers.get('Content-Encoding')).toBe('deflate');

        const tie = await run({
            'Accept-Encoding': 'deflate;q=0.5, gzip;q=0.5',
        });
        expect(tie.headers.get('Content-Encoding')).toBe('gzip');

        const zero = await run({ 'Accept-Encoding': 'gzip;q=0' });
        expect(zero.headers.get('Content-Encoding')).toBeNull();
    });

    it('honors wildcard and identity', async () => {
        const run = await makeApp([
            compress({ threshold: 1, encodings: ['gzip', 'deflate'] }),
        ]);

        const wildcard = await run({ 'Accept-Encoding': '*' });
        expect(wildcard.headers.get('Content-Encoding')).toBe('gzip');

        const wildcardZero = await run({ 'Accept-Encoding': '*;q=0' });
        expect(wildcardZero.headers.get('Content-Encoding')).toBeNull();

        const exceptGzip = await run({
            'Accept-Encoding': 'gzip;q=0, *;q=0.8',
        });
        expect(exceptGzip.headers.get('Content-Encoding')).toBe('deflate');

        const identity = await run({ 'Accept-Encoding': 'identity' });
        expect(identity.headers.get('Content-Encoding')).toBeNull();

        const preferIdentity = await run({
            'Accept-Encoding': 'gzip;q=0.5, identity;q=0.8',
        });
        expect(preferIdentity.headers.get('Content-Encoding')).toBeNull();

        const identityForbidden = await run({
            'Accept-Encoding': 'gzip;q=0.5, identity;q=0',
        });
        expect(identityForbidden.headers.get('Content-Encoding')).toBe('gzip');
    });

    it('offers only encodings the runtime supports', async () => {
        const original = globalThis.CompressionStream;
        const Real = original;
        class GzipOnly {
            constructor(format: string) {
                if (format !== 'gzip') {
                    throw new TypeError(`unsupported format ${format}`);
                }
                return new Real('gzip' as CompressionFormat);
            }
        }
        Object.defineProperty(globalThis, 'CompressionStream', {
            value: GzipOnly,
            writable: true,
            configurable: true,
        });
        let hook: Hook;
        try {
            hook = compress({
                threshold: 1,
                encodings: ['zstd', 'br', 'gzip'],
            }) as Hook;
        } finally {
            Object.defineProperty(globalThis, 'CompressionStream', {
                value: original,
                writable: true,
                configurable: true,
            });
        }
        const run = await makeApp([hook]);

        const onlyUnsupported = await run({ 'Accept-Encoding': 'zstd, br' });
        expect(onlyUnsupported.headers.get('Content-Encoding')).toBeNull();

        const fallback = await run({
            'Accept-Encoding': 'zstd;q=0.9, gzip;q=0.5',
        });
        expect(fallback.headers.get('Content-Encoding')).toBe('gzip');
    });

    it('skips compression when no runtime support exists', async () => {
        const original = globalThis.CompressionStream;
        Object.defineProperty(globalThis, 'CompressionStream', {
            value: undefined,
            writable: true,
            configurable: true,
        });
        let hook: Hook;
        try {
            hook = compress({ threshold: 1 }) as Hook;
        } finally {
            Object.defineProperty(globalThis, 'CompressionStream', {
                value: original,
                writable: true,
                configurable: true,
            });
        }
        const run = await makeApp([hook]);
        const res = await run({ 'Accept-Encoding': 'gzip, deflate' });
        expect(res.headers.get('Content-Encoding')).toBeNull();
        expect(await res.text()).toBe(payload);
    });

    it('rejects unknown encoding names at startup', () => {
        expect(() =>
            compress({
                encodings: ['gzip', 'lz4' as unknown as 'gzip'],
            })
        ).toThrow(/\[burger-api\]/);
        expect(() =>
            compress({
                encodings: 'gzip' as unknown as ('gzip' | 'deflate')[],
            })
        ).toThrow(/\[burger-api\]/);
    });
});
