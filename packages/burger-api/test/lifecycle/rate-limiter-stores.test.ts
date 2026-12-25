/**
 * Rate limiter shared stores: custom stores, store failures, SQLite on a real
 * file (shared instances, bursts, bounded cleanup), Redis fakes and optional
 * real Redis tests through REDIS_URL.
 */
import { afterEach, describe, it, expect, setSystemTime } from 'bun:test';
import { createServer, type Server, type Socket } from 'node:net';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Database } from 'bun:sqlite';
import { Burger } from '../../src/index';
import type { ForwardHook } from '../../src/lifecycle/types';
import {
    rateLimit,
    hashKey,
    type RateLimitStore,
} from '../../../../ecosystem/hooks/rate-limiter/rate-limiter';
import { sqliteStore } from '../../../../ecosystem/hooks/rate-limiter/sqlite-store';
import {
    redisStore,
    type RedisRateLimitClient,
} from '../../../../ecosystem/hooks/rate-limiter/redis-store';

function makeHandler(
    limiter: ReturnType<typeof rateLimit>,
    get: () => Response = () => Response.json({ ok: true })
) {
    const burger = new Burger({
        apiRoutes: [
            {
                path: '/api',
                handlers: { GET: get },
                openapi: {},
            },
        ],
    });
    burger.usePlugin({
        name: 'rate-limit-store-test',
        hooks: { beforeRoute: limiter as unknown as ForwardHook },
    });
    return burger.fetchHandler();
}

function captureConsole() {
    const errors: string[] = [];
    const warnings: string[] = [];
    const originalError = console.error;
    const originalWarn = console.warn;
    console.error = (...args: unknown[]) => {
        errors.push(args.map((arg) => String(arg)).join(' '));
    };
    console.warn = (...args: unknown[]) => {
        warnings.push(args.map((arg) => String(arg)).join(' '));
    };
    return {
        errors,
        warnings,
        restore() {
            console.error = originalError;
            console.warn = originalWarn;
        },
    };
}

const tempDirs: string[] = [];
const closers: Array<() => void> = [];

function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'burger-rate-limit-'));
    tempDirs.push(dir);
    return dir;
}

function track<T extends { close(): void }>(store: T): T {
    closers.push(() => store.close());
    return store;
}

afterEach(() => {
    for (const close of closers.splice(0)) {
        close();
    }
    for (const dir of tempDirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

describe('rate-limiter custom store', () => {
    it('receives the hashed key and windowMs and drives headers', async () => {
        const calls: Array<{ key: string; windowMs: number }> = [];
        const store: RateLimitStore = {
            async hit(key, windowMs) {
                calls.push({ key, windowMs });
                return { count: 1, resetAt: 1_800_000_000_000 };
            },
        };

        const handler = await makeHandler(
            rateLimit({
                maxRequests: 5,
                windowMs: 12345,
                keyGenerator: () => 'client-a',
                store,
            })
        );
        const res = await handler(new Request('http://localhost/api'));

        expect(res.status).toBe(200);
        expect(calls).toEqual([
            { key: await hashKey('client-a'), windowMs: 12345 },
        ]);
        expect(res.headers.get('X-RateLimit-Limit')).toBe('5');
        expect(res.headers.get('X-RateLimit-Remaining')).toBe('4');
        expect(res.headers.get('X-RateLimit-Reset')).toBe(
            String(Math.ceil(1_800_000_000_000 / 1000))
        );
    });

    it('enforces the limit from the store count', async () => {
        let count = 0;
        const store: RateLimitStore = {
            async hit() {
                count++;
                return { count, resetAt: Date.now() + 60_000 };
            },
        };
        const handler = await makeHandler(
            rateLimit({
                maxRequests: 2,
                store,
                keyGenerator: () => 'client-b',
            })
        );

        const statuses: number[] = [];
        for (let i = 0; i < 3; i++) {
            const res = await handler(new Request('http://localhost/api'));
            statuses.push(res.status);
            if (res.status === 429) {
                expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
                expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(
                    0
                );
            }
        }
        expect(statuses).toEqual([200, 200, 429]);
    });

    it('allows requests when the store fails and logs at most once a minute', async () => {
        const originalNow = Date.now;
        let now = originalNow();
        Date.now = () => now;
        const logs = captureConsole();

        try {
            const store: RateLimitStore = {
                async hit() {
                    throw new Error('store down: internal detail');
                },
            };
            const handler = await makeHandler(
                rateLimit({ store, keyGenerator: () => 'client-c' })
            );

            const first = await handler(new Request('http://localhost/api'));
            expect(first.status).toBe(200);
            expect(await first.text()).not.toContain('internal detail');
            expect(logs.errors).toHaveLength(1);

            await handler(new Request('http://localhost/api'));
            expect(logs.errors).toHaveLength(1);

            now += 59_999;
            await handler(new Request('http://localhost/api'));
            expect(logs.errors).toHaveLength(1);

            now += 1;
            await handler(new Request('http://localhost/api'));
            expect(logs.errors).toHaveLength(2);
            expect(logs.errors[0]).toContain('[burger-api]');
        } finally {
            logs.restore();
            Date.now = originalNow;
        }
    });

    it('denies when onStoreError is deny without leaking the store error', async () => {
        const logs = captureConsole();
        try {
            const store: RateLimitStore = {
                async hit() {
                    throw new Error('redis password leaked here');
                },
            };
            const handler = await makeHandler(
                rateLimit({
                    store,
                    onStoreError: 'deny',
                    keyGenerator: () => 'client-d',
                })
            );

            const res = await handler(new Request('http://localhost/api'));
            expect(res.status).toBe(429);
            expect(res.headers.get('X-RateLimit-Limit')).toBe('100');
            expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
            expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0);
            const body = await res.text();
            expect(body).not.toContain('redis password');
            expect(body).not.toContain('leaked');
            expect(logs.errors).toHaveLength(1);
        } finally {
            logs.restore();
        }
    });

    it('uses decrement when skipping failed requests', async () => {
        let count = 0;
        const store: RateLimitStore = {
            async hit() {
                count++;
                return { count, resetAt: Date.now() + 60_000 };
            },
            async decrement() {
                count = Math.max(0, count - 1);
            },
        };
        const handler = await makeHandler(
            rateLimit({
                maxRequests: 1,
                store,
                keyGenerator: () => 'client-e',
                skipFailedRequests: true,
            }),
            () => Response.json({ error: 'nope' }, { status: 500 })
        );

        for (let i = 0; i < 3; i++) {
            const res = await handler(new Request('http://localhost/api'));
            expect(res.status).toBe(500);
        }
        expect(count).toBe(0);
    });

    it('rejects invalid options at startup', () => {
        expect(() =>
            rateLimit({
                onStoreError: 'maybe' as 'allow' | 'deny',
            })
        ).toThrow(/\[burger-api\]/);
        expect(() =>
            rateLimit({ store: {} as unknown as RateLimitStore })
        ).toThrow(/\[burger-api\]/);
    });
});

describe('rate-limiter SQLite store', () => {
    it('counts per key, keeps the window reset time, and isolates prefixes', async () => {
        const dir = makeTempDir();
        const path = join(dir, 'rate-limit.sqlite');
        const a = track(sqliteStore({ path, prefix: 'a:' }));
        const b = track(sqliteStore({ path, prefix: 'b:' }));

        const first = await a.hit('client', 40);
        expect(first.count).toBe(1);
        const second = await a.hit('client', 40);
        expect(second.count).toBe(2);
        expect(second.resetAt).toBe(first.resetAt);

        expect((await b.hit('client', 40)).count).toBe(1);

        await Bun.sleep(80);
        const third = await a.hit('client', 40);
        expect(third.count).toBe(1);
        expect(third.resetAt).toBeGreaterThan(first.resetAt);
    });

    it('shares one limit between two store instances on the same file', async () => {
        const dir = makeTempDir();
        const path = join(dir, 'shared.sqlite');
        const a = track(sqliteStore({ path, prefix: 'shared:' }));
        const b = track(sqliteStore({ path, prefix: 'shared:' }));

        const appA = await makeHandler(
            rateLimit({
                maxRequests: 3,
                windowMs: 60_000,
                store: a,
                keyGenerator: () => 'client',
            })
        );
        const appB = await makeHandler(
            rateLimit({
                maxRequests: 3,
                windowMs: 60_000,
                store: b,
                keyGenerator: () => 'client',
            })
        );

        const statuses: number[] = [];
        for (const handler of [appA, appB, appA, appB]) {
            const res = await handler(new Request('http://localhost/api'));
            statuses.push(res.status);
        }
        expect(statuses).toEqual([200, 200, 200, 429]);
    });

    it('counts a concurrent burst exactly across two store instances', async () => {
        const dir = makeTempDir();
        const path = join(dir, 'burst.sqlite');
        const a = track(sqliteStore({ path, prefix: 'burst:' }));
        const b = track(sqliteStore({ path, prefix: 'burst:' }));

        const results = await Promise.all(
            Array.from({ length: 200 }, (_, i) =>
                (i % 2 === 0 ? a : b).hit('same-client', 60_000)
            )
        );
        const counts = results.map((r) => r.count).sort((x, y) => x - y);
        expect(counts).toEqual(
            Array.from({ length: 200 }, (_, i) => i + 1)
        );

        const limiter = rateLimit({
            maxRequests: 25,
            windowMs: 60_000,
            store: a,
            keyGenerator: () => 'burst-limiter',
        });
        const handler = await makeHandler(limiter);
        const statuses = await Promise.all(
            Array.from({ length: 50 }, () =>
                handler(new Request('http://localhost/api')).then(
                    (res) => res.status
                )
            )
        );
        expect(statuses.filter((s) => s === 200)).toHaveLength(25);
        expect(statuses.filter((s) => s === 429)).toHaveLength(25);
    });

    it('cleans expired rows in bounded batches through an index', async () => {
        const dir = makeTempDir();
        const path = join(dir, 'cleanup.sqlite');
        const store = track(sqliteStore({ path, prefix: 'clean:' }));
        const db = new Database(path);
        closers.push(() => db.close());

        const indexes = db
            .query("SELECT name FROM pragma_index_list('rate_limits')")
            .all() as Array<{ name: string }>;
        expect(indexes.map((i) => i.name)).toContain(
            'idx_rate_limits_reset_at'
        );

        const insert = db.query(
            'INSERT OR REPLACE INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?)'
        );
        const expiredAt = Date.now() - 1000;
        for (let i = 0; i < 150; i++) {
            insert.run(`clean:old-${i}`, expiredAt);
        }
        const countRows = (): number =>
            (
                db
                    .query('SELECT COUNT(*) AS c FROM rate_limits')
                    .get() as { c: number }
            ).c;

        expect(countRows()).toBe(150);
        await store.hit('live', 60_000);
        expect(countRows()).toBe(51);
        await store.hit('live', 60_000);
        expect(countRows()).toBe(1);
    });

    it('rejects invalid options and values', async () => {
        expect(() =>
            sqliteStore({ prefix: 1 as unknown as string })
        ).toThrow(/\[burger-api\]/);
        expect(() =>
            sqliteStore({ client: {} as unknown as Database })
        ).toThrow(/\[burger-api\]/);
        const store = track(sqliteStore());
        await expect(store.hit('k', 0)).rejects.toThrow(/\[burger-api\]/);
    });
});

class FakeRateLimitRedis implements RedisRateLimitClient {
    entries = new Map<string, { count: number; expiresAt: number }>();
    calls: Array<{
        script: string;
        numkeys: number;
        args: Array<string | number>;
    }> = [];

    async eval(script: string, numkeys: number, ...args: Array<string | number>) {
        this.calls.push({ script, numkeys, args });
        const key = String(args[0]);
        if (script.includes('INCR')) {
            const ttlMs = Number(args[1]);
            let entry = this.entries.get(key);
            if (!entry || entry.expiresAt <= Date.now()) {
                entry = { count: 0, expiresAt: Date.now() + ttlMs };
                this.entries.set(key, entry);
            }
            entry.count++;
            return [entry.count, Math.max(0, entry.expiresAt - Date.now())];
        }
        if (script.includes('DECR')) {
            const entry = this.entries.get(key);
            if (!entry || entry.expiresAt <= Date.now() || entry.count <= 0) {
                return 0;
            }
            if (entry.expiresAt - Date.now() > Number(args[1])) return 0;
            entry.count--;
            return entry.count;
        }
        throw new Error('unexpected script');
    }
}

describe('rate-limiter Redis store (fake client)', () => {
    it('uses the Lua script atomically with prefix, TTL and resetAt', async () => {
        const fake = new FakeRateLimitRedis();
        const store = redisStore({ client: fake, prefix: 'app:' });
        const before = Date.now();

        const first = await store.hit('client', 5000);
        expect(first.count).toBe(1);
        expect(first.resetAt).toBeGreaterThanOrEqual(before + 5000);
        expect(fake.calls).toHaveLength(1);
        expect(fake.calls[0]!.numkeys).toBe(1);
        expect(fake.calls[0]!.args).toEqual(['app:client', 5000]);
        expect(fake.calls[0]!.script).toContain('INCR');
        expect(fake.calls[0]!.script).toContain('PTTL');
        expect(fake.calls[0]!.script).toContain('PEXPIRE');

        const second = await store.hit('client', 5000);
        expect(second.count).toBe(2);
        expect(Math.abs(second.resetAt - first.resetAt)).toBeLessThan(5);

        await store.decrement('client', second.resetAt);
        expect(fake.calls[2]!.script).toContain('DECR');
        expect(fake.calls[2]!.args).toEqual(['app:client', expect.any(Number)]);
        expect((await store.hit('client', 5000)).count).toBe(2);

        const other = redisStore({ client: fake, prefix: 'other:' });
        expect((await other.hit('client', 5000)).count).toBe(1);

        // The provided client is left open by close().
        const closing = redisStore({ client: fake });
        closing.close();
        expect((await closing.hit('x', 1000)).count).toBe(1);
    });

    it('resets the count after the window expires', async () => {
        const fake = new FakeRateLimitRedis();
        const store = redisStore({ client: fake });
        expect((await store.hit('client', 25)).count).toBe(1);
        expect((await store.hit('client', 25)).count).toBe(2);
        await Bun.sleep(45);
        expect((await store.hit('client', 25)).count).toBe(1);
    });

    it('rejects bad clients and replies with burger-api errors', async () => {
        expect(() =>
            redisStore({ client: {} as unknown as RedisRateLimitClient })
        ).toThrow(/\[burger-api\]/);
        const bad = redisStore({
            client: {
                async eval() {
                    return 'not an array';
                },
            },
        });
        await expect(bad.hit('client', 1000)).rejects.toThrow(
            /\[burger-api\]/
        );
    });
});

/** Answers just enough of the Redis protocol for `hit()`, and can go away. */
class StandInRedis {
    private server: Server | undefined;
    private sockets = new Set<Socket>();
    private hits = 0;
    port = 0;

    async start(): Promise<void> {
        this.server = createServer((socket) => {
            this.sockets.add(socket);
            socket.on('error', () => {});
            socket.on('close', () => this.sockets.delete(socket));
            socket.on('data', (data) => {
                const text = data.toString();
                if (text.includes('HELLO')) {
                    socket.write('%1\r\n+server\r\n+redis\r\n');
                }
                for (const _ of text.matchAll(/EVAL/g)) {
                    socket.write(`*2\r\n:${++this.hits}\r\n:1000\r\n`);
                }
            });
        });
        await new Promise<void>((resolve) =>
            this.server!.listen(this.port, '127.0.0.1', resolve)
        );
        this.port = (this.server!.address() as { port: number }).port;
    }

    async stop(): Promise<void> {
        for (const socket of this.sockets) socket.destroy();
        await new Promise((resolve) => this.server!.close(resolve));
    }
}

describe('Redis going down', () => {
    afterEach(() => {
        setSystemTime();
    });

    it('fails after the timeout, then at once, and recovers by itself', async () => {
        const redis = new StandInRedis();
        await redis.start();
        const store = redisStore({
            url: `redis://127.0.0.1:${redis.port}`,
            timeout: 200,
        });
        try {
            expect((await store.hit('k', 1000)).count).toBe(1);

            await redis.stop();
            await Bun.sleep(20);
            await expect(store.hit('k', 1000)).rejects.toThrow('within 200 ms');
            const start = performance.now();
            await expect(store.hit('k', 1000)).rejects.toThrow('not answering');
            expect(performance.now() - start).toBeLessThan(50);

            await redis.start();
            // Skip the pause, and give the client time to reconnect.
            setSystemTime(new Date(Date.now() + 6000));
            let count = 0;
            for (let i = 0; i < 50 && count === 0; i++) {
                await Bun.sleep(100);
                count = await store.hit('k', 1000).then(
                    (hit) => hit.count,
                    () => {
                        setSystemTime(new Date(Date.now() + 6000));
                        return 0;
                    }
                );
            }
            expect(count).toBeGreaterThan(1);
        } finally {
            store.close();
            await redis.stop();
        }
    });

    it('rejects an invalid timeout', () => {
        expect(() => redisStore({ timeout: 0 })).toThrow('timeout');
    });
});

describe('undoing a hit after its window ended', () => {
    // A slow request can finish in the next window. Lowering that count would
    // allow extra requests.
    const check = async (
        store: Required<RateLimitStore>,
        windowMs: number
    ): Promise<void> => {
        const key = crypto.randomUUID();
        const old = await store.hit(key, windowMs);
        await Bun.sleep(windowMs + 20);
        expect((await store.hit(key, 5000)).count).toBe(1);
        await store.decrement(key, old.resetAt);
        // Also with a clock that says the old window is just about to end.
        await store.decrement(key, Date.now() + 5);
        expect((await store.hit(key, 5000)).count).toBe(2);
    };

    it('changes nothing in SQLite', async () => {
        const store = sqliteStore();
        await check(store as Required<RateLimitStore>, 40);
        store.close();
    });

    it('changes nothing in Redis (fake client)', async () => {
        const store = redisStore({ client: new FakeRateLimitRedis() });
        await check(store as Required<RateLimitStore>, 40);
    });

    it.skipIf(!process.env.REDIS_URL)('changes nothing in Redis', async () => {
        const store = redisStore({ url: process.env.REDIS_URL });
        await check(store as Required<RateLimitStore>, 40);
        store.close();
    });
});

describe('sqliteStore with an existing database', () => {
    it('leaves it open on close()', () => {
        const db = new Database(':memory:');
        sqliteStore({ client: db }).close();
        expect(db.query('SELECT 1 AS one').get()).toEqual({ one: 1 });
        db.close();
    });
});

const REDIS_URL = process.env.REDIS_URL ?? '';

describe.skipIf(!REDIS_URL)('rate-limiter Redis store (REDIS_URL)', () => {
    it('increments atomically and always has a TTL', async () => {
        const client = new Bun.RedisClient(REDIS_URL);
        const prefix = `burger-test:rl:${crypto.randomUUID()}:`;
        const hashed = await hashKey('client-a');
        const store = redisStore({ client, prefix });
        try {
            const first = await store.hit(hashed, 5000);
            expect(first.count).toBe(1);
            const pttl = await client.pttl(prefix + hashed);
            expect(pttl).toBeGreaterThan(0);
            expect(pttl).toBeLessThanOrEqual(5000);

            const second = await store.hit(hashed, 5000);
            expect(second.count).toBe(2);
            expect(await client.pttl(prefix + hashed)).toBeGreaterThan(0);

            await store.decrement(hashed, second.resetAt);
            expect((await store.hit(hashed, 5000)).count).toBe(2);
            expect(await client.pttl(prefix + hashed)).toBeGreaterThan(0);
        } finally {
            await client.del(prefix + hashed);
            client.close();
        }
    });

    it('counts a concurrent burst exactly and resets after expiry', async () => {
        const client = new Bun.RedisClient(REDIS_URL);
        const prefix = `burger-test:rl-burst:${crypto.randomUUID()}:`;
        const burstKey = await hashKey('burst');
        const resetKey = await hashKey('reset');
        const store = redisStore({ client, prefix });
        try {
            const results = await Promise.all(
                Array.from({ length: 50 }, () => store.hit(burstKey, 5000))
            );
            expect(
                results.map((r) => r.count).sort((a, b) => a - b)
            ).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
            expect(await client.pttl(prefix + burstKey)).toBeGreaterThan(0);

            expect((await store.hit(resetKey, 40)).count).toBe(1);
            await Bun.sleep(80);
            expect((await store.hit(resetKey, 40)).count).toBe(1);
        } finally {
            await client.del(prefix + burstKey, prefix + resetKey);
            client.close();
        }
    });
});
