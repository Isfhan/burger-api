import type { SessionStore } from './session';

/**
 * Small client interface used by the Redis session store. Bun's RedisClient
 * and ioredis have compatible methods; other clients can wrap them.
 */
export interface RedisSessionClient {
    get(key: string): Promise<string | null>;
    set(key: string, value: string, px: 'PX', milliseconds: number): Promise<unknown>;
    del(key: string): Promise<unknown>;
}

export interface RedisStoreOptions {
    /**
     * Existing Redis client (Bun.RedisClient, ioredis, or an adapter).
     * When set, the store uses it and does not close it.
     */
    client?: RedisSessionClient;

    /**
     * Redis URL used when no client is given. Defaults to Bun's standard
     * REDIS_URL lookup.
     */
    url?: string;

    /**
     * Prefix for all keys.
     * @default "session:"
     */
    prefix?: string;
}

export interface RedisSessionStore extends SessionStore {
    /** Close the client created by this store. An existing client stays open. */
    close(): void;
}

const DEFAULT_MAX_AGE_SECONDS = 86400;

function maxAgeToMs(maxAge: number | undefined): number {
    const seconds = maxAge ?? DEFAULT_MAX_AGE_SECONDS;
    if (!Number.isFinite(seconds) || seconds <= 0) {
        throw new Error(
            '[burger-api] redisStore() maxAge must be a positive number of seconds.'
        );
    }
    return Math.max(1, Math.ceil(seconds * 1000));
}

/**
 * Session store backed by Redis. Expiry is handled by Redis with PX
 * milliseconds on each write.
 */
export function redisStore(
    options: RedisStoreOptions = {}
): RedisSessionStore {
    const { client: provided, url, prefix = 'session:' } = options;

    if (typeof prefix !== 'string') {
        throw new Error('[burger-api] redisStore() prefix must be a string.');
    }
    if (
        provided &&
        (typeof provided.get !== 'function' ||
            typeof provided.set !== 'function' ||
            typeof provided.del !== 'function')
    ) {
        throw new Error(
            '[burger-api] redisStore() client must provide get(key), set(key, value, "PX", ms) and del(key).'
        );
    }

    let client: RedisSessionClient;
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
        const instance = new BunRedis(url);
        created = instance as unknown as { close?: () => void };
        client = instance as unknown as RedisSessionClient;
    }

    let closed = false;

    return {
        async get(id: string): Promise<Record<string, unknown> | null> {
            const raw = await client.get(`${prefix}${id}`);
            if (raw === null || raw === undefined) {
                return null;
            }
            return JSON.parse(raw) as Record<string, unknown>;
        },

        async set(
            id: string,
            data: Record<string, unknown>,
            maxAge?: number
        ): Promise<void> {
            const ms = maxAgeToMs(maxAge);
            await client.set(
                `${prefix}${id}`,
                JSON.stringify(data),
                'PX',
                ms
            );
        },

        async destroy(id: string): Promise<void> {
            await client.del(`${prefix}${id}`);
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
