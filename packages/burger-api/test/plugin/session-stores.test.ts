/**
 * Session stores: SQLite on a real temp file (shared instances, expiry,
 * bounded cleanup), Redis fake client logic, optional real Redis tests
 * through REDIS_URL, plugin rotation/destroy and no session ID logging.
 */
import { afterEach, describe, it, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Database } from 'bun:sqlite';
import { Burger } from '../../src/index';
import {
    session,
    type SessionStore,
} from '../../../../ecosystem/plugins/session/session';
import { sqliteStore } from '../../../../ecosystem/plugins/session/sqlite-store';
import {
    redisStore,
    type RedisSessionClient,
} from '../../../../ecosystem/plugins/session/redis-store';

interface SessionCtx {
    session?: Record<string, unknown>;
}

function makeBurger(plugin: ReturnType<typeof session>) {
    const burger = new Burger({
        apiRoutes: [
            {
                path: '/api/login',
                handlers: {
                    POST: (ctx: unknown) => {
                        (ctx as SessionCtx).session = { userId: 'u1' };
                        return Response.json({ ok: true });
                    },
                },
                config: { auth: false },
                openapi: {},
            },
            {
                path: '/api/count',
                handlers: {
                    GET: (ctx: unknown) => {
                        const data = (ctx as SessionCtx).session;
                        if (data) {
                            data.count = ((data.count as number) ?? 0) + 1;
                        }
                        return Response.json({
                            hasSession: !!data,
                            count: (data?.count as number) ?? 0,
                        });
                    },
                },
                config: { auth: false },
                openapi: {},
            },
            {
                path: '/api/logout',
                handlers: {
                    POST: (ctx: unknown) => {
                        (ctx as SessionCtx).session = undefined;
                        return Response.json({ ok: true });
                    },
                },
                config: { auth: false },
                openapi: {},
            },
        ],
    });
    burger.usePlugin(plugin);
    return burger;
}

function signedIdFrom(setCookie: string | null): string {
    expect(setCookie).toBeTruthy();
    return setCookie!.split(';')[0]!.split('=')[1]!;
}

function unsignedId(signed: string): string {
    return signed.split('.')[0]!;
}

function captureAllConsole() {
    const lines: string[] = [];
    const originals = {
        log: console.log,
        warn: console.warn,
        error: console.error,
        info: console.info,
    };
    for (const key of ['log', 'warn', 'error', 'info'] as const) {
        console[key] = (...args: unknown[]) => {
            lines.push(args.map((arg) => String(arg)).join(' '));
        };
    }
    return {
        lines,
        restore() {
            console.log = originals.log;
            console.warn = originals.warn;
            console.error = originals.error;
            console.info = originals.info;
        },
    };
}

const tempDirs: string[] = [];
const closers: Array<() => void> = [];

function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'burger-session-store-'));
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

describe('session SQLite store', () => {
    it('round-trips data, shares the file between instances, and uses prefixes', async () => {
        const dir = makeTempDir();
        const path = join(dir, 'sessions.sqlite');
        const a = track(sqliteStore({ path, prefix: 'app:' }));
        const b = track(sqliteStore({ path, prefix: 'app:' }));
        const other = track(sqliteStore({ path, prefix: 'other:' }));

        await a.set('id1', { userId: 'u1' }, 60);
        expect(await b.get('id1')).toEqual({ userId: 'u1' });
        expect(await other.get('id1')).toBeNull();

        await b.destroy('id1');
        expect(await a.get('id1')).toBeNull();
    });

    it('rejects and deletes expired sessions', async () => {
        const dir = makeTempDir();
        const path = join(dir, 'expiry.sqlite');
        const store = track(sqliteStore({ path, prefix: 's:' }));
        const db = new Database(path);
        closers.push(() => db.close());

        await store.set('exp', { userId: 'u1' }, 0.02);
        await Bun.sleep(50);
        expect(await store.get('exp')).toBeNull();

        const row = db
            .query('SELECT COUNT(*) AS c FROM sessions WHERE key = ?')
            .get('s:exp') as { c: number };
        expect(row.c).toBe(0);
    });

    it('cleans expired rows in bounded batches through an index', async () => {
        const dir = makeTempDir();
        const path = join(dir, 'cleanup.sqlite');
        const store = track(sqliteStore({ path, prefix: 'clean:' }));
        const db = new Database(path);
        closers.push(() => db.close());

        const indexes = db
            .query("SELECT name FROM pragma_index_list('sessions')")
            .all() as Array<{ name: string }>;
        expect(indexes.map((i) => i.name)).toContain(
            'idx_sessions_expires_at'
        );

        const insert = db.query(
            'INSERT OR REPLACE INTO sessions (key, data, expires_at) VALUES (?, ?, ?)'
        );
        const expiredAt = Date.now() - 1000;
        for (let i = 0; i < 150; i++) {
            insert.run(`clean:old-${i}`, '{"old":true}', expiredAt);
        }
        const expiredCount = (): number =>
            (
                db
                    .query(
                        'SELECT COUNT(*) AS c FROM sessions WHERE expires_at <= ?'
                    )
                    .get(Date.now()) as { c: number }
            ).c;

        await store.set('live', { ok: true }, 60);
        expect(expiredCount()).toBe(50);
        await store.set('live2', { ok: true }, 60);
        expect(expiredCount()).toBe(0);
    });

    it('rejects invalid options and maxAge values', async () => {
        expect(() =>
            sqliteStore({ prefix: 1 as unknown as string })
        ).toThrow(/\[burger-api\]/);
        expect(() =>
            sqliteStore({ client: {} as unknown as Database })
        ).toThrow(/\[burger-api\]/);
        const store = track(sqliteStore());
        await expect(store.set('id', {}, 0)).rejects.toThrow(
            /\[burger-api\]/
        );
    });
});

describe('session plugin with SQLite store', () => {
    it('rotates and destroys entries and never logs session IDs', async () => {
        const dir = makeTempDir();
        const path = join(dir, 'plugin.sqlite');
        const store = track(sqliteStore({ path }));
        const logs = captureAllConsole();
        try {
            const burger = makeBurger(
                session({
                    store,
                    secret: 'test-secret-0123456789abcdef',
                })
            );
            const handler = await burger.fetchHandler();

            const login = await handler(
                new Request('http://localhost/api/login', { method: 'POST' })
            );
            const signed1 = signedIdFrom(login.headers.get('Set-Cookie'));
            const id1 = unsignedId(signed1);
            expect(await store.get(id1)).toEqual({ userId: 'u1' });

            const count = await handler(
                new Request('http://localhost/api/count', {
                    headers: { Cookie: `session_id=${signed1}` },
                })
            );
            const signed2 = signedIdFrom(count.headers.get('Set-Cookie'));
            const id2 = unsignedId(signed2);
            expect(id2).not.toBe(id1);
            expect(await store.get(id1)).toBeNull();
            expect(await store.get(id2)).toEqual({
                userId: 'u1',
                count: 1,
            });

            const logout = await handler(
                new Request('http://localhost/api/logout', {
                    method: 'POST',
                    headers: { Cookie: `session_id=${signed2}` },
                })
            );
            expect(logout.headers.get('Set-Cookie')).toContain('Max-Age=0');
            expect(await store.get(id2)).toBeNull();

            const output = logs.lines.join('\n');
            expect(output).not.toContain(id1);
            expect(output).not.toContain(id2);
            expect(output).not.toContain(signed1);
            expect(output).not.toContain(signed2);
        } finally {
            logs.restore();
        }
    });
});

class FakeSessionRedis implements RedisSessionClient {
    entries = new Map<string, { value: string; expiresAt: number }>();
    calls: Array<{ op: string; args: unknown[] }> = [];

    async get(key: string): Promise<string | null> {
        this.calls.push({ op: 'get', args: [key] });
        const entry = this.entries.get(key);
        if (!entry) return null;
        if (entry.expiresAt <= Date.now()) {
            this.entries.delete(key);
            return null;
        }
        return entry.value;
    }

    async set(
        key: string,
        value: string,
        px: 'PX',
        milliseconds: number
    ): Promise<unknown> {
        this.calls.push({ op: 'set', args: [key, value, px, milliseconds] });
        if (px !== 'PX') {
            throw new Error('expected PX');
        }
        this.entries.set(key, {
            value,
            expiresAt: Date.now() + milliseconds,
        });
        return 'OK';
    }

    async del(key: string): Promise<unknown> {
        this.calls.push({ op: 'del', args: [key] });
        return this.entries.delete(key) ? 1 : 0;
    }
}

describe('session Redis store (fake client)', () => {
    it('stores JSON with a PX expiry, prefixes keys, and deletes on destroy', async () => {
        const fake = new FakeSessionRedis();
        const store = redisStore({ client: fake, prefix: 'app:' });

        await store.set('id1', { userId: 'u1' });
        expect(fake.calls[0]).toEqual({
            op: 'set',
            args: ['app:id1', '{"userId":"u1"}', 'PX', 86_400_000],
        });
        expect(await store.get('id1')).toEqual({ userId: 'u1' });
        expect(fake.calls[1]).toEqual({ op: 'get', args: ['app:id1'] });

        await store.destroy('id1');
        expect(fake.calls[2]).toEqual({ op: 'del', args: ['app:id1'] });
        expect(await store.get('id1')).toBeNull();
    });

    it('uses the given maxAge and treats expired entries as missing', async () => {
        const fake = new FakeSessionRedis();
        const store = redisStore({ client: fake, prefix: 'x:' });
        await store.set('id1', { userId: 'u1' }, 60);
        expect(fake.calls[0]!.args[3]).toBe(60_000);

        await store.set('short', { userId: 'u1' }, 0.02);
        await Bun.sleep(50);
        expect(await store.get('short')).toBeNull();
    });

    it('rejects invalid clients, prefixes and maxAge values', async () => {
        expect(() =>
            redisStore({ client: {} as unknown as RedisSessionClient })
        ).toThrow(/\[burger-api\]/);
        expect(() =>
            redisStore({ prefix: 1 as unknown as string })
        ).toThrow(/\[burger-api\]/);
        const store = redisStore({ client: new FakeSessionRedis() });
        await expect(store.set('id', {}, 0)).rejects.toThrow(
            /\[burger-api\]/
        );
    });
});

const REDIS_URL = process.env.REDIS_URL ?? '';

describe.skipIf(!REDIS_URL)('session Redis store (REDIS_URL)', () => {
    it('stores, expires by TTL, and deletes on destroy', async () => {
        const client = new Bun.RedisClient(REDIS_URL);
        const prefix = `burger-test:session:${crypto.randomUUID()}:`;
        const store = redisStore({ client, prefix });
        try {
            await store.set('id1', { userId: 'u1' }, 5);
            expect(await store.get('id1')).toEqual({ userId: 'u1' });
            const pttl = await client.pttl(prefix + 'id1');
            expect(pttl).toBeGreaterThan(0);
            expect(pttl).toBeLessThanOrEqual(5000);

            await store.destroy('id1');
            expect(await store.get('id1')).toBeNull();
            expect(await client.exists(prefix + 'id1')).toBe(false);

            await store.set('short', { userId: 'u1' }, 0.05);
            expect(await client.pttl(prefix + 'short')).toBeGreaterThan(0);
            await Bun.sleep(120);
            expect(await store.get('short')).toBeNull();
            expect(await client.exists(prefix + 'short')).toBe(false);
        } finally {
            await client.del(prefix + 'id1', prefix + 'short');
            client.close();
        }
    });
});
