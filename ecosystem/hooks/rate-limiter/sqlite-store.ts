import { Database } from 'bun:sqlite';
import type { RateLimitHit, RateLimitStore } from './rate-limiter';

export interface SqliteStoreOptions {
    /**
     * Path to the SQLite database file. Defaults to ":memory:".
     */
    path?: string;

    /**
     * Existing open bun:sqlite Database. When set, `path` is ignored.
     */
    client?: Database;

    /**
     * Prefix for all keys in the table.
     * @default "rate-limit:"
     */
    prefix?: string;
}

export interface SqliteRateLimitStore extends RateLimitStore {
    /** Undo one hit atomically. */
    decrement(key: string, resetAt: number): Promise<void>;

    /** Close the database opened by this store. An existing one stays open. */
    close(): void;
}

interface RateLimitRow {
    count: number;
    reset_at: number;
}

/** Maximum expired rows removed by one hit. */
const CLEANUP_BATCH = 100;

/**
 * Shared rate limit store backed by SQLite (Bun only).
 *
 * The database uses WAL mode and a busy timeout so several processes or store
 * instances can share one file. Every hit is one atomic UPSERT with RETURNING.
 */
export function sqliteStore(
    options: SqliteStoreOptions = {}
): SqliteRateLimitStore {
    const { path = ':memory:', client, prefix = 'rate-limit:' } = options;

    if (typeof prefix !== 'string') {
        throw new Error('[burger-api] sqliteStore() prefix must be a string.');
    }
    if (client && typeof client.run !== 'function') {
        throw new Error(
            '[burger-api] sqliteStore() client must be a bun:sqlite Database.'
        );
    }

    const db = client ?? new Database(path);
    // First, so that several processes can start at the same time.
    db.run('PRAGMA busy_timeout = 5000');
    db.run('PRAGMA journal_mode = WAL');
    // Safe with WAL, and does not wait for the disk on every write.
    if (!client) db.run('PRAGMA synchronous = NORMAL');
    db.run(
        `CREATE TABLE IF NOT EXISTS rate_limits (
            key TEXT PRIMARY KEY,
            count INTEGER NOT NULL,
            reset_at INTEGER NOT NULL
        )`
    );
    db.run(
        'CREATE INDEX IF NOT EXISTS idx_rate_limits_reset_at ON rate_limits (reset_at)'
    );

    const hitStmt = db.query<RateLimitRow, [string, number, number]>(
        `INSERT INTO rate_limits (key, count, reset_at)
         VALUES (?1, 1, ?2)
         ON CONFLICT(key) DO UPDATE SET
             count = CASE
                 WHEN rate_limits.reset_at <= ?3 THEN 1
                 ELSE rate_limits.count + 1
             END,
             reset_at = CASE
                 WHEN rate_limits.reset_at <= ?3 THEN excluded.reset_at
                 ELSE rate_limits.reset_at
             END
         RETURNING count, reset_at`
    );
    // Bounded cleanup through the reset_at index, never a full table scan.
    const cleanupStmt = db.query<unknown, [number, number]>(
        `DELETE FROM rate_limits
         WHERE key IN (
             SELECT key FROM rate_limits
             WHERE reset_at <= ?1
             LIMIT ?2
         )`
    );
    const decrementStmt = db.query<unknown, [string, number]>(
        'UPDATE rate_limits SET count = MAX(count - 1, 0) WHERE key = ?1 AND reset_at = ?2'
    );

    let closed = false;

    return {
        async hit(key: string, windowMs: number): Promise<RateLimitHit> {
            if (!Number.isFinite(windowMs) || windowMs <= 0) {
                throw new Error(
                    '[burger-api] sqliteStore() windowMs must be a positive number.'
                );
            }
            const now = Date.now();
            const resetAt = now + windowMs;
            const row = hitStmt.get(`${prefix}${key}`, resetAt, now);
            if (
                !row ||
                typeof row.count !== 'number' ||
                typeof row.reset_at !== 'number'
            ) {
                throw new Error(
                    '[burger-api] sqliteStore() hit returned no row.'
                );
            }
            cleanupStmt.run(now, CLEANUP_BATCH);
            return { count: row.count, resetAt: row.reset_at };
        },

        async decrement(key: string, resetAt: number): Promise<void> {
            decrementStmt.run(`${prefix}${key}`, resetAt);
        },

        close(): void {
            if (closed) return;
            closed = true;
            if (!client) db.close();
        },
    };
}
