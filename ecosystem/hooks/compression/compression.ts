import type { BurgerContext, ForwardHookResult } from 'burger-api';

/**
 * Compression encodings the hook can negotiate. `br` and `zstd` are sent as
 * those HTTP `Content-Encoding` names when the runtime supports them.
 */
export type CompressionEncoding = 'br' | 'zstd' | 'gzip' | 'deflate';

/**
 * Configuration options for the compression hook.
 */
export interface CompressionOptions {
    /**
     * Minimum response size (in bytes) to compress.
     * Responses smaller than this will not be compressed.
     * @default 1024 (1KB)
     */
    threshold?: number;

    /**
     * Compression algorithms to offer, in the server's order of preference.
     * Encodings the runtime does not support are skipped at startup.
     * @default ['zstd', 'br', 'gzip', 'deflate']
     */
    encodings?: CompressionEncoding[];

    /**
     * Content types to compress. If not specified, compresses all types.
     * Use this to only compress specific MIME types.
     *
     * @default undefined (compress all)
     */
    contentTypes?: string[] | RegExp;

    /**
     * Content types to exclude from compression.
     * Useful for excluding already-compressed formats.
     *
     * @default ['image/', 'video/', 'audio/', 'font/']
     */
    excludeContentTypes?: string[] | RegExp;
}

/** The order offered by default, before runtime support is applied. */
const DEFAULT_ENCODINGS: readonly CompressionEncoding[] = [
    'zstd',
    'br',
    'gzip',
    'deflate',
];

const ALL_ENCODINGS: readonly CompressionEncoding[] = [
    'br',
    'zstd',
    'gzip',
    'deflate',
];

/**
 * Constructor names to try for each HTTP encoding. Runtimes differ: Bun and
 * Node accept named formats such as `brotli` for `br`, while other
 * implementations may accept `br` itself.
 */
const PROBE_FORMATS: Record<CompressionEncoding, readonly string[]> = {
    br: ['br', 'brotli'],
    zstd: ['zstd'],
    gzip: ['gzip'],
    deflate: ['deflate'],
};

type CompressionFormatName = ConstructorParameters<typeof CompressionStream>[0];

interface ActiveEncoding {
    encoding: CompressionEncoding;
    format: CompressionFormatName;
}

type CompressorConstructor = new (
    format: CompressionFormatName
) => CompressionStream;

/**
 * Detects which formats this runtime can compress with by constructing a
 * `CompressionStream` once per candidate at startup.
 */
function detectSupportedEncodings(): Map<CompressionEncoding, CompressionFormatName> {
    const supported = new Map<CompressionEncoding, CompressionFormatName>();
    const Ctor = (
        globalThis as {
            CompressionStream?: CompressorConstructor;
        }
    ).CompressionStream;
    if (typeof Ctor !== 'function') {
        return supported;
    }

    for (const encoding of ALL_ENCODINGS) {
        for (const candidate of PROBE_FORMATS[encoding]) {
            try {
                new Ctor(candidate as CompressionFormatName);
                supported.set(encoding, candidate as CompressionFormatName);
                break;
            } catch {
                // Try the next possible name; unsupported formats throw.
            }
        }
    }
    return supported;
}

/**
 * Creates a hook that compresses response bodies with the first encoding the
 * client accepts and this runtime supports. Skips small responses, bodiless
 * responses, already-encoded responses, event streams, `no-transform`
 * responses, excluded content types and partial content.
 *
 * @param options - Configuration options for compression behavior
 * @returns A hook function that compresses responses
 *
 * @example
 * ```typescript
 * // Basic usage with defaults
 * const compression = compress();
 *
 * // Only compress responses larger than 2KB
 * const compression = compress({ threshold: 2048 });
 *
 * // Prefer Brotli, then gzip
 * const compression = compress({ encodings: ['br', 'gzip'] });
 * ```
 */
export function compress(
    options: CompressionOptions = {}
): (ctx: BurgerContext) => Promise<ForwardHookResult> | ForwardHookResult {
    const {
        threshold = 1024, // 1KB
        encodings,
        contentTypes,
        excludeContentTypes = ['image/', 'video/', 'audio/', 'font/'],
    } = options;

    if (encodings !== undefined) {
        if (!Array.isArray(encodings)) {
            throw new Error(
                '[burger-api] compress() encodings must be an array of "br", "zstd", "gzip" or "deflate".'
            );
        }
        for (const encoding of encodings) {
            if (!ALL_ENCODINGS.includes(encoding)) {
                throw new Error(
                    `[burger-api] compress() unknown encoding ${JSON.stringify(encoding)}. ` +
                        'Use "br", "zstd", "gzip" or "deflate".'
                );
            }
        }
    }

    const supported = detectSupportedEncodings();
    const configured = encodings ?? DEFAULT_ENCODINGS;
    const active: ActiveEncoding[] = [];
    const seen = new Set<CompressionEncoding>();
    for (const encoding of configured) {
        if (seen.has(encoding)) continue;
        seen.add(encoding);
        const format = supported.get(encoding);
        if (format !== undefined) {
            active.push({ encoding, format });
        }
    }

    return (ctx: BurgerContext): ForwardHookResult => {
        if (active.length === 0) {
            return undefined;
        }

        const acceptEncoding = ctx.headers.get('Accept-Encoding') || '';
        if (!acceptEncoding.trim()) {
            return undefined;
        }

        const selected = negotiateEncoding(acceptEncoding, active);
        if (!selected) {
            return undefined;
        }

        return async (response: Response): Promise<Response> => {
            // Skip already compressed responses.
            if (response.headers.has('Content-Encoding')) {
                return response;
            }

            // Skip responses with no body.
            if (!response.body || response.status === 204 || response.status === 304) {
                return response;
            }

            const contentType = response.headers.get('Content-Type') || '';

            // Skip responses that must not be transformed: range responses,
            // live event streams, and `Cache-Control: no-transform`.
            if (
                response.status === 206 ||
                contentType.toLowerCase().startsWith('text/event-stream') ||
                hasNoTransform(response.headers.get('Cache-Control'))
            ) {
                return response;
            }

            // Apply the exclude list, and the include list when one is set.
            if (shouldExcludeContentType(contentType, excludeContentTypes)) {
                return response;
            }

            if (contentTypes && !shouldIncludeContentType(contentType, contentTypes)) {
                return response;
            }

            const body = await response.arrayBuffer();

            // Skip responses below the threshold.
            if (body.byteLength < threshold) {
                return new Response(body, {
                    status: response.status,
                    statusText: response.statusText,
                    headers: response.headers,
                });
            }

            let compressedBody: ArrayBuffer;

            try {
                compressedBody = await compressData(body, selected.format);
            } catch (error) {
                // Compression failed: send the original body.
                console.error('Compression failed:', error);
                return new Response(body, {
                    status: response.status,
                    statusText: response.statusText,
                    headers: response.headers,
                });
            }

            const shouldUseCompressed = compressedBody.byteLength < body.byteLength;
            const finalBody = shouldUseCompressed ? compressedBody : body;

            const headers = new Headers(response.headers);

            if (shouldUseCompressed) {
                headers.set('Content-Encoding', selected.encoding);
                appendVary(headers, 'Accept-Encoding');
            }

            headers.set('Content-Length', finalBody.byteLength.toString());

            // Compressed responses are left without Content-Length so they
            // can be sent chunked.
            if (shouldUseCompressed) {
                headers.delete('Content-Length');
            }

            return new Response(finalBody, {
                status: response.status,
                statusText: response.statusText,
                headers,
            });
        };
    };
}

/** Fallback quality for an unlisted `identity` coding. */
const MIN_QUALITY = 0.0001;

interface ParsedAcceptEncoding {
    explicit: Map<string, number>;
    wildcard: number | null;
}

function parseAcceptEncoding(header: string): ParsedAcceptEncoding {
    const explicit = new Map<string, number>();
    let wildcard: number | null = null;

    for (const part of header.split(',')) {
        const token = part.trim();
        if (!token) continue;

        const pieces = token.split(';');
        const coding = pieces[0]!.trim().toLowerCase();
        if (!coding) continue;

        let q = 1;
        for (let i = 1; i < pieces.length; i++) {
            const param = pieces[i]!.trim();
            const match = /^q\s*=\s*(.+)$/i.exec(param);
            if (!match) continue;
            const value = Number(match[1]!.trim());
            q = Number.isFinite(value) && value >= 0 && value <= 1 ? value : 0;
            break;
        }

        if (coding === '*') {
            wildcard = wildcard === null ? q : Math.max(wildcard, q);
        } else {
            const previous = explicit.get(coding);
            explicit.set(coding, previous === undefined ? q : Math.max(previous, q));
        }
    }

    return { explicit, wildcard };
}

/**
 * Picks the server-preferred active encoding that the client accepts, honoring
 * q-values, `q=0`, `*` and `identity`. Returns `undefined` when the client
 * prefers the uncompressed representation.
 */
function negotiateEncoding(
    header: string,
    active: readonly ActiveEncoding[]
): ActiveEncoding | undefined {
    const parsed = parseAcceptEncoding(header);
    const explicitIdentity = parsed.explicit.get('identity');

    let identityQuality: number;
    if (explicitIdentity !== undefined) {
        identityQuality = explicitIdentity;
    } else if (parsed.wildcard !== null) {
        identityQuality = parsed.wildcard;
    } else {
        identityQuality = MIN_QUALITY;
    }

    let best: ActiveEncoding | undefined;
    let bestQuality = 0;

    for (const candidate of active) {
        const name = candidate.encoding;
        let quality: number;
        if (parsed.explicit.has(name)) {
            quality = parsed.explicit.get(name)!;
        } else if (parsed.wildcard !== null) {
            quality = parsed.wildcard;
        } else {
            quality = 0;
        }

        if (quality <= 0) continue;
        // Active encodings are in server preference order, so equal quality
        // keeps the first one.
        if (best === undefined || quality > bestQuality) {
            best = candidate;
            bestQuality = quality;
        }
    }

    if (best === undefined) {
        return undefined;
    }

    return bestQuality >= identityQuality ? best : undefined;
}

/**
 * Compress data using the runtime's `CompressionStream` for the given format.
 */
async function compressData(
    data: ArrayBuffer,
    format: CompressionFormatName
): Promise<ArrayBuffer> {
    const Ctor = (
        globalThis as {
            CompressionStream?: CompressorConstructor;
        }
    ).CompressionStream;
    if (typeof Ctor !== 'function') {
        throw new Error('CompressionStream is not available in this runtime');
    }

    const stream = new ReadableStream({
        start(controller) {
            controller.enqueue(new Uint8Array(data));
            controller.close();
        },
    });

    const compressedStream = stream.pipeThrough(new Ctor(format));
    const reader = compressedStream.getReader();
    const chunks: Uint8Array[] = [];

    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
    }

    const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const result = new Uint8Array(totalLength);
    let offset = 0;
    for (const chunk of chunks) {
        result.set(chunk, offset);
        offset += chunk.length;
    }

    return result.buffer;
}

/**
 * True when `Cache-Control` contains the `no-transform` directive.
 */
function hasNoTransform(cacheControl: string | null): boolean {
    if (!cacheControl) {
        return false;
    }
    return cacheControl
        .split(',')
        .some((directive) => directive.trim().toLowerCase() === 'no-transform');
}

/**
 * Append `token` to `Vary` without dropping tokens set by other hooks.
 * De-duplicates case-insensitively; `Vary: *` already covers everything.
 */
function appendVary(headers: Headers, token: string): void {
    const vary = headers.get('Vary');
    if (!vary) {
        headers.set('Vary', token);
        return;
    }

    const tokens = vary
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean);
    const lower = tokens.map((value) => value.toLowerCase());

    if (lower.includes('*') || lower.includes(token.toLowerCase())) {
        return;
    }

    headers.set('Vary', `${tokens.join(', ')}, ${token}`);
}

/**
 * Check if content type should be excluded from compression.
 */
function shouldExcludeContentType(
    contentType: string,
    excludeTypes: string[] | RegExp
): boolean {
    if (excludeTypes instanceof RegExp) {
        return excludeTypes.test(contentType);
    }

    return excludeTypes.some((type) => contentType.startsWith(type));
}

/**
 * Check if content type should be included in compression.
 */
function shouldIncludeContentType(
    contentType: string,
    includeTypes: string[] | RegExp
): boolean {
    if (includeTypes instanceof RegExp) {
        return includeTypes.test(contentType);
    }

    return includeTypes.some((type) => contentType.includes(type));
}
