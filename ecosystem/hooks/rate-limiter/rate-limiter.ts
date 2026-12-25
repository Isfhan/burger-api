import type { BurgerContext, ForwardHookResult } from 'burger-api';

/**
 * Result of one atomic rate limit hit.
 */
export interface RateLimitHit {
    /** Number of hits in the current window, including this one. */
    count: number;

    /** Unix timestamp in milliseconds when the current window ends. */
    resetAt: number;
}

/**
 * Shared rate limit store. `hit` must be atomic: concurrent requests for the
 * same key must never read the same count.
 */
export interface RateLimitStore {
    /**
     * Count one hit for `key` in a fixed window of `windowMs` milliseconds.
     */
    hit(key: string, windowMs: number): Promise<RateLimitHit>;

    /**
     * Optional. Undo one hit, used by `skipFailedRequests` and
     * `skipSuccessfulRequests`. The bundled Redis and SQLite stores implement
     * it atomically. `resetAt` is what `hit` returned: when that window is
     * over, nothing may change, or the next window would allow extra requests.
     */
    decrement?(key: string, resetAt: number): Promise<void> | void;
}

/**
 * Configuration options for the rate limiter hook.
 */
export interface RateLimiterOptions {
    /**
     * Time window in milliseconds for rate limiting.
     * @default 60000 (1 minute)
     */
    windowMs?: number;

    /**
     * Maximum number of requests allowed per window.
     * @default 100
     */
    maxRequests?: number;

    /**
     * Custom key generator function to identify clients.
     * By default, uses the client's socket IP (`ctx.ip`), or the
     * `X-Forwarded-For` / `X-Real-IP` header when `trustProxy` is enabled.
     *
     * @param ctx - The request context
     * @returns A unique identifier for the client
     */
    keyGenerator?: (ctx: BurgerContext) => string;

    /**
     * Whether to trust `X-Forwarded-For` / `X-Real-IP` headers as the client
     * identity (falling back to `ctx.ip` when they are absent). Only enable
     * when the app is served behind a proxy that overwrites these headers on
     * every request; otherwise a client can spoof them to bypass the limit.
     * Behind a proxy WITHOUT this option, every client has the proxy's
     * socket IP and therefore shares one bucket.
     * @default false
     */
    trustProxy?: boolean;

    /**
     * Custom handler for when rate limit is exceeded.
     * If not provided, returns a default 429 response.
     *
     * @param ctx - The request context
     * @returns Response to send when rate limit is exceeded
     */
    handler?: (ctx: BurgerContext) => Response;

    /**
     * Whether to skip failed requests (requests that throw errors).
     * If true, failed requests won't count against the rate limit.
     * @default false
     */
    skipFailedRequests?: boolean;

    /**
     * Whether to skip successful requests (2xx status codes).
     * If true, only failed requests count against the rate limit.
     * @default false
     */
    skipSuccessfulRequests?: boolean;

    /**
     * Shared store for counters. Defaults to an in-memory map that is
     * synchronous and per process.
     */
    store?: RateLimitStore;

    /**
     * What to do when a custom store fails. `'allow'` lets the request
     * through; `'deny'` answers with the limit handler (default 429). The
     * store error is never sent to the client and is logged at most once per
     * minute.
     * @default 'allow'
     */
    onStoreError?: 'allow' | 'deny';
}

interface RateLimitRecord {
    count: number;
    resetTime: number;
}

/**
 * Creates a hook that limits each client to `maxRequests` per `windowMs`
 * (default 100 per minute) using an in-memory counter, and answers
 * over-limit requests with 429.
 *
 * @param options - Configuration options for rate limiting
 * @returns A hook function that enforces rate limits
 *
 * @example
 * ```typescript
 * // Basic usage: 100 requests per minute
 * const rateLimiter = rateLimit();
 *
 * // 50 requests per 15 minutes
 * const rateLimiter = rateLimit({
 *   windowMs: 15 * 60 * 1000,
 *   maxRequests: 50
 * });
 *
 * // Key by API key instead of IP
 * const rateLimiter = rateLimit({
 *   keyGenerator: (ctx) => ctx.headers.get('X-API-Key') || 'anonymous'
 * });
 * ```
 */
export function rateLimit(options: RateLimiterOptions = {}): (ctx: BurgerContext) => Promise<ForwardHookResult> | ForwardHookResult {
    const {
        windowMs = 60000, // 1 minute
        maxRequests = 100,
        keyGenerator,
        handler = defaultHandler,
        skipFailedRequests = false,
        skipSuccessfulRequests = false,
        trustProxy = false,
        store: customStore,
        onStoreError = 'allow',
    } = options;

    if (onStoreError !== 'allow' && onStoreError !== 'deny') {
        throw new Error(
            `[burger-api] rateLimit() invalid onStoreError ${JSON.stringify(onStoreError)}. Use "allow" or "deny".`
        );
    }
    if (customStore && typeof customStore.hit !== 'function') {
        throw new Error(
            '[burger-api] rateLimit() store must provide hit(key, windowMs).'
        );
    }

    // The default store is synchronous so it adds no promise to the hot path.
    let memory: Map<string, RateLimitRecord> | undefined;
    if (!customStore) {
        memory = new Map<string, RateLimitRecord>();

        // Drop expired records every minute.
        const cleanupInterval = setInterval(() => {
            const now = Date.now();
            for (const [key, record] of memory!.entries()) {
                if (now > record.resetTime) {
                    memory!.delete(key);
                }
            }
        }, 60000);

        // Don't keep the process alive just for cleanup
        try {
            cleanupInterval.unref?.();
        } catch {
            // Not available in every runtime
        }

        // Clear the interval on exit so tests don't leak timers.
        if (typeof process !== 'undefined' && process.on) {
            try {
                process.on('exit', () => clearInterval(cleanupInterval));
            } catch {
                // Ignore if process.on is not available
            }
        }
    }

    // Warn once per limiter when a request carries no client identity.
    let warnedNoIdentity = false;

    // Store errors are logged at most once per minute.
    let lastStoreErrorLogAt: number | null = null;
    const reportStoreError = (err: unknown): void => {
        const now = Date.now();
        if (
            lastStoreErrorLogAt !== null &&
            now - lastStoreErrorLogAt < 60000
        ) {
            return;
        }
        lastStoreErrorLogAt = now;
        const detail = err instanceof Error ? err.message : String(err);
        console.error(
            `[burger-api] rate-limiter: store failed (${detail}). ` +
                (onStoreError === 'deny'
                    ? 'Denying requests while the store fails (onStoreError: "deny").'
                    : 'Allowing requests while the store fails (onStoreError: "allow").')
        );
    };

    const limitExceededResponse = (
        ctx: BurgerContext,
        resetTime: number,
        now: number
    ): Response => {
        const response = handler(ctx);
        const headers = new Headers(response.headers);

        headers.set('X-RateLimit-Limit', maxRequests.toString());
        headers.set('X-RateLimit-Remaining', '0');
        headers.set('X-RateLimit-Reset', Math.ceil(resetTime / 1000).toString());
        headers.set('Retry-After', Math.ceil((resetTime - now) / 1000).toString());

        return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
        });
    };

    const withLimitHeaders = (
        response: Response,
        remaining: number,
        resetTime: number
    ): Response => {
        const headers = new Headers(response.headers);
        headers.set('X-RateLimit-Limit', maxRequests.toString());
        headers.set('X-RateLimit-Remaining', remaining.toString());
        headers.set('X-RateLimit-Reset', Math.ceil(resetTime / 1000).toString());

        return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
        });
    };

    return async (ctx: BurgerContext): Promise<ForwardHookResult> => {
        let rawKey: string | null;
        if (keyGenerator) {
            rawKey = keyGenerator(ctx);
        } else {
            rawKey = defaultKeyGenerator(ctx, trustProxy);
        }

        // No identity (no client address, no trusted proxy header): such
        // requests share ONE bucket. That still caps anonymous traffic;
        // warn once so the degradation isn't silent.
        if (!rawKey) {
            if (!warnedNoIdentity) {
                warnedNoIdentity = true;
                console.warn(
                    '[burger-api/rate-limiter] Could not determine the client IP (ctx.ip is undefined); ' +
                        'requests without a client identity share a single rate-limit bucket. ' +
                        'Set `trustProxy` behind a proxy that overwrites X-Forwarded-For, or provide a `keyGenerator`.'
                );
            }
            rawKey = SHARED_BUCKET_KEY;
        }

        const key = await hashKey(rawKey);
        const now = Date.now();

        let count: number;
        let resetTime: number;
        let memoryRecord: RateLimitRecord | undefined;

        if (memory) {
            memoryRecord = memory.get(key);

            if (!memoryRecord || now > memoryRecord.resetTime) {
                memoryRecord = {
                    count: 0,
                    resetTime: now + windowMs,
                };
                memory.set(key, memoryRecord);
            }

            memoryRecord.count++;
            count = memoryRecord.count;
            resetTime = memoryRecord.resetTime;
        } else {
            try {
                const hit = await customStore!.hit(key, windowMs);
                count = hit.count;
                resetTime = hit.resetAt;
            } catch (err) {
                reportStoreError(err);
                if (onStoreError === 'deny') {
                    return limitExceededResponse(ctx, now + windowMs, now);
                }
                return undefined;
            }
        }

        const remaining = Math.max(0, maxRequests - count);

        if (count > maxRequests) {
            return limitExceededResponse(ctx, resetTime, now);
        }

        // Transform the response so skipped requests don't count.
        if (skipFailedRequests || skipSuccessfulRequests) {
            return async (response: Response): Promise<Response> => {
                const shouldSkip =
                    (skipFailedRequests && response.status >= 400) ||
                    (skipSuccessfulRequests && response.status >= 200 && response.status < 300);

                let currentCount = count;
                if (shouldSkip) {
                    if (memoryRecord) {
                        memoryRecord.count--;
                        currentCount = memoryRecord.count;
                    } else if (customStore?.decrement) {
                        try {
                            await customStore.decrement(key, resetTime);
                            currentCount = Math.max(0, count - 1);
                        } catch (err) {
                            reportStoreError(err);
                            if (onStoreError === 'deny') {
                                const failNow = Date.now();
                                return limitExceededResponse(
                                    ctx,
                                    failNow + windowMs,
                                    failNow
                                );
                            }
                        }
                    }
                }

                return withLimitHeaders(
                    response,
                    Math.max(0, maxRequests - currentCount),
                    resetTime
                );
            };
        }

        return (response: Response): Promise<Response> => {
            return Promise.resolve(
                withLimitHeaders(response, remaining, resetTime)
            );
        };
    };
}

/**
 * Hash a key with SHA-256 (full 256-bit digest).
 * Uses Bun's optimized CryptoHasher when available, falling back to
 * WebCrypto `crypto.subtle` for other runtimes.
 */
export async function hashKey(key: string): Promise<string> {
    // Use Bun's optimized CryptoHasher if available (much faster than crypto.subtle)
    if (typeof Bun !== 'undefined' && Bun.CryptoHasher) {
        try {
            const hasher = new Bun.CryptoHasher('sha256');
            hasher.update(key);
            return hasher.digest('hex');
        } catch {
            // Fallback if CryptoHasher fails
        }
    }

    const data = new TextEncoder().encode(key);
    const digest = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest), (b) =>
        b.toString(16).padStart(2, '0')
    ).join('');
}

/** Bucket key shared by requests without any client identity. */
const SHARED_BUCKET_KEY = '\0burger-api:no-client-identity';

/**
 * Default key generator: the client's IP address.
 * With `trustProxy`, the first `X-Forwarded-For` entry (or `X-Real-IP`) is
 * used; those headers are client-controlled otherwise, so they are ignored
 * without it. Falls back to the socket peer address (`ctx.ip`). Returns
 * `null` when no identity is available.
 */
function defaultKeyGenerator(
    ctx: BurgerContext,
    trustProxy: boolean
): string | null {
    if (trustProxy) {
        // The proxy must overwrite (not append to) X-Forwarded-For.
        const forwarded = ctx.headers.get('X-Forwarded-For');
        if (forwarded) {
            const ip = forwarded.split(',')[0]!.trim();
            if (ip) {
                return ip;
            }
        }

        const realIp = ctx.headers.get('X-Real-IP');
        if (realIp) {
            const ip = realIp.trim();
            if (ip) {
                return ip;
            }
        }
    }

    return ctx.ip || null;
}

/**
 * Default handler for rate limit exceeded.
 */
function defaultHandler(_ctx: BurgerContext): Response {
    return Response.json(
        {
            error: 'Too Many Requests',
            message: 'You have exceeded the rate limit. Please try again later.',
        },
        {
            status: 429,
            statusText: 'Too Many Requests',
        }
    );
}
