import { Database } from 'bun:sqlite';
import type { SessionStore } from './session';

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
     * @default "session:"
     */
    prefix?: string;
}

export interface SqliteSessionStore extends SessionStore {
    /** Close the database opened by this store. An existing one stays open. */
    close(): void;
}

interface SessionRow {
    data: string;
    expires_at: number;
}

const DEFAULT_MAX_AGE_SECONDS = 86400;

/** Maximum expired rows removed by one set. */
const CLEANUP_BATCH = 100;

function maxAgeToMs(maxAge: number | undefined): number {
    const seconds = maxAge ?? DEFAULT_MAX_AGE_SECONDS;
    if (!Number.isFinite(seconds) || seconds <= 0) {
        throw new Error(
            '[burger-api] sqliteStore() maxAge must be a positive number of seconds.'
        );
    }
    return Math.ceil(seconds * 1000);
}

/**
 * Session store backed by SQLite (Bun only).
 *
 * The database uses WAL mode and a busy timeout so several processes or store
 * instances can share one file. Expired sessions are rejected on read and
 * removed in bounded batches.
 */
export function sqliteStore(
    options: SqliteStoreOptions = {}
): SqliteSessionStore {
    const { path = ':memory:', client, prefix = 'session:' } = options;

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
        `CREATE TABLE IF NOT EXISTS sessions (
            key TEXT PRIMARY KEY,
            data TEXT NOT NULL,
            expires_at INTEGER NOT NULL
        )`
    );
    db.run(
        'CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions (expires_at)'
    );

    const getStmt = db.query<SessionRow, [string]>(
        'SELECT data, expires_at FROM sessions WHERE key = ?1'
    );
    const setStmt = db.query<unknown, [string, string, number]>(
        `INSERT INTO sessions (key, data, expires_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET
             data = excluded.data,
             expires_at = excluded.expires_at`
    );
    const deleteStmt = db.query<unknown, [string]>(
        'DELETE FROM sessions WHERE key = ?1'
    );
    // Bounded cleanup through the expires_at index, never a full table scan.
    const cleanupStmt = db.query<unknown, [number, number]>(
        `DELETE FROM sessions
         WHERE key IN (
             SELECT key FROM sessions
             WHERE expires_at <= ?1
             LIMIT ?2
         )`
    );

    let closed = false;

    return {
        async get(id: string): Promise<Record<string, unknown> | null> {
            const key = `${prefix}${id}`;
            const row = getStmt.get(key);
            if (!row) {
                return null;
            }
            if (row.expires_at <= Date.now()) {
                deleteStmt.run(key);
                return null;
            }
            return JSON.parse(row.data) as Record<string, unknown>;
        },

        async set(
            id: string,
            data: Record<string, unknown>,
            maxAge?: number
        ): Promise<void> {
            const now = Date.now();
            const expiresAt = now + maxAgeToMs(maxAge);
            setStmt.run(`${prefix}${id}`, JSON.stringify(data), expiresAt);
            cleanupStmt.run(now, CLEANUP_BATCH);
        },

        async destroy(id: string): Promise<void> {
            deleteStmt.run(`${prefix}${id}`);
        },

        close(): void {
            if (closed) return;
            closed = true;
            if (!client) db.close();
        },
    };
}
