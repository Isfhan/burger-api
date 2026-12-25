import type { RateLimitHit, RateLimitStore } from './rate-limiter';

/**
 * Small client interface used by the Redis rate limit store. Bun's
 * RedisClient and ioredis have a compatible `eval`; other clients can wrap
 * their EVAL call.
 */
export interface RedisRateLimitClient {
    eval(
        script: string,
        numkeys: number,
        ...keysAndArgs: (string | number)[]
    ): Promise<unknown>;
}

export interface RedisStoreOptions {
    /**
     * Existing Redis client (Bun.RedisClient, ioredis, or an adapter).
     * When set, the store uses it and does not close it.
     */
    client?: RedisRateLimitClient;

    /**
     * Redis URL used when no client is given. Defaults to Bun's standard
     * REDIS_URL lookup.
     */
    url?: string;

    /**
     * Prefix for all keys.
     * @default "rate-limit:"
     */
    prefix?: string;

    /**
     * Milliseconds to wait for an answer before the command fails.
     * @default 1000
     */
    timeout?: number;
}

export interface RedisRateLimitStore extends RateLimitStore {
    /** Undo one hit atomically. */
    decrement(key: string, resetAt: number): Promise<void>;

    /** Close the client created by this store. An existing client stays open. */
    close(): void;
}

// One Lua script makes INCR and the expiry atomic: no request can observe a
// key without a TTL, and the count and remaining TTL return together.
const HIT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
    redis.call('PEXPIRE', KEYS[1], ARGV[1])
    ttl = tonumber(ARGV[1])
end
return {count, ttl}
`;

// DECR keeps the existing TTL and never creates a key without an expiry.
// ARGV[1] is the time left in the window that was counted. A key that lives
// longer belongs to a newer window and is left alone.
const DECREMENT_SCRIPT = `
local current = tonumber(redis.call('GET', KEYS[1]) or '0')
if current <= 0 or redis.call('PTTL', KEYS[1]) > tonumber(ARGV[1]) then
    return 0
end
return redis.call('DECR', KEYS[1])
`;

/** How long to skip Redis after it did not answer in time. */
const PAUSE_MS = 5000;

/**
 * Makes commands fail instead of letting every request wait for a Redis that
 * is down: after one timeout, commands fail at once for a few seconds.
 */
function failFast(
    timeoutMs: number
): <T>(command: () => Promise<T>) => Promise<T> {
    let pausedUntil = 0;
    return async (command) => {
        if (Date.now() < pausedUntil) {
            throw new Error('Redis is not answering');
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
                pausedUntil = Date.now() + PAUSE_MS;
                reject(new Error(`Redis did not answer within ${timeoutMs} ms`));
            }, timeoutMs);
        });
        try {
            return await Promise.race([command(), late]);
        } finally {
            clearTimeout(timer);
        }
    };
}

/**
 * Shared rate limit store backed by Redis.
 *
 * Uses `eval` with a Lua script so incrementing a counter and giving it an
 * expiry happen in one atomic operation.
 */
export function redisStore(
    options: RedisStoreOptions = {}
): RedisRateLimitStore {
    const { client: provided, url, prefix = 'rate-limit:', timeout = 1000 } = options;

    if (typeof prefix !== 'string') {
        throw new Error('[burger-api] redisStore() prefix must be a string.');
    }
    if (!Number.isFinite(timeout) || timeout <= 0) {
        throw new Error(
            '[burger-api] redisStore() timeout must be a number of milliseconds above 0.'
        );
    }
    if (provided && typeof provided.eval !== 'function') {
        throw new Error(
            '[burger-api] redisStore() client must provide eval(script, numkeys, ...args).'
        );
    }

    let client: RedisRateLimitClient;
    let created: { close?: () => void } | undefined;

    if (provided) {
        client = provided;
    } else {
        const BunRedis = typeof Bun !== 'undefined' ? Bun.RedisClient : undefined;
        if (typeof BunRedis !== 'function') {
            throw new Error(
                "[burger-api] redisStore() needs Bun's RedisClient. Run on Bun or pass an existing client in `client`."
            );
        }
        // By default the client gives up after a while and stays disconnected,
        // even when Redis is back. Keep trying instead.
        const instance = new BunRedis(url, { maxRetries: 1_000_000_000 });
        created = instance as unknown as { close?: () => void };
        client = instance as unknown as RedisRateLimitClient;
    }

    const run = failFast(timeout);
    let closed = false;

    return {
        async hit(key: string, windowMs: number): Promise<RateLimitHit> {
            if (!Number.isFinite(windowMs) || windowMs <= 0) {
                throw new Error(
                    '[burger-api] redisStore() windowMs must be a positive number.'
                );
            }
            const ttlMs = Math.max(1, Math.ceil(windowMs));
            const reply = await run(() =>
                client.eval(HIT_SCRIPT, 1, `${prefix}${key}`, ttlMs)
            );
            if (!Array.isArray(reply) || reply.length < 2) {
                throw new Error(
                    '[burger-api] redisStore() expected [count, ttl] from EVAL.'
                );
            }
            const count = Number(reply[0]);
            const ttl = Number(reply[1]);
            if (!Number.isFinite(count) || !Number.isFinite(ttl)) {
                throw new Error(
                    '[burger-api] redisStore() EVAL returned a non-numeric count or ttl.'
                );
            }
            return { count, resetAt: Date.now() + Math.max(0, ttl) };
        },

        async decrement(key: string, resetAt: number): Promise<void> {
            const left = resetAt - Date.now();
            if (left <= 0) return;
            await run(() =>
                client.eval(
                    DECREMENT_SCRIPT,
                    1,
                    `${prefix}${key}`,
                    // `resetAt` includes the time the answer took to arrive, so
                    // it is never earlier than the real end. Allow for rounding.
                    Math.ceil(left) + 1
                )
            );
        },

        close(): void {
            if (closed) return;
            closed = true;
            if (created && typeof created.close === 'function') {
                created.close();
            }
        },
    };
}
