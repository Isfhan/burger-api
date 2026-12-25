import { HTTPError } from 'burger-api';
import type { BurgerContext, ForwardHookResult, Plugin } from 'burger-api';

/**
 * A saved response. Headers never include `Set-Cookie`.
 */
export interface IdempotencyStoredResponse {
    status: number;
    statusText: string;
    headers: [string, string][];
    body: Uint8Array;
}

/**
 * Result of an atomic `begin` claim in a store.
 *
 * - `started`: this request owns the key and should run the handler. `claim` is
 *   unique to it.
 * - `replay`: a completed response is stored for the same fingerprint.
 * - `pending`: the same request is still running.
 * - `conflict`: the key was used with a different method, path or body.
 */
export type IdempotencyBeginResult =
    | { state: 'started'; claim: string }
    | { state: 'replay'; response: IdempotencyStoredResponse }
    | { state: 'pending' }
    | { state: 'conflict' };

/**
 * Async store contract for the idempotency hook. `begin` must be atomic:
 * checking the key and claiming it for this request is one operation, so
 * concurrent requests with the same key cannot both start. `ttl` is in
 * seconds. `complete` and `release` must do nothing when `claim` no longer owns
 * the key, because the entry expired and another request took it.
 */
export interface IdempotencyStore {
    begin(
        key: string,
        fingerprint: string,
        ttl: number
    ): Promise<IdempotencyBeginResult>;
    complete(
        key: string,
        claim: string,
        response: IdempotencyStoredResponse,
        ttl: number
    ): Promise<void>;
    release(key: string, claim: string): Promise<void>;
}

/** Options for the in-memory idempotency store. */
export interface MemoryIdempotencyStoreOptions {
    /**
     * Maximum number of saved responses. The oldest one is dropped when there
     * are more. Running requests do not count and are never dropped.
     * @default 1000
     */
    maxEntries?: number;
}

interface MemoryEntry {
    fingerprint: string;
    claim: string;
    state: 'pending' | 'complete';
    response?: IdempotencyStoredResponse;
    expiresAt: number;
}

/**
 * Bounded in-memory idempotency store. Entries expire after their TTL and the
 * oldest saved response is dropped when there are more than `maxEntries`. It is per server
 * instance; use a shared store for multiple instances.
 */
export class MemoryIdempotencyStore implements IdempotencyStore {
    private readonly entries = new Map<string, MemoryEntry>();
    private readonly maxEntries: number;
    /** How many entries hold a saved response. */
    private saved = 0;

    constructor(options: MemoryIdempotencyStoreOptions | number = {}) {
        const maxEntries =
            typeof options === 'number' ? options : options.maxEntries ?? 1000;
        if (!Number.isInteger(maxEntries) || maxEntries < 1) {
            throw new Error(
                '[burger-api] MemoryIdempotencyStore maxEntries must be a positive integer.'
            );
        }
        this.maxEntries = maxEntries;
    }

    private remove(key: string): void {
        if (this.entries.get(key)?.state === 'complete') this.saved--;
        this.entries.delete(key);
    }

    private prune(now: number): void {
        for (const [key, entry] of this.entries) {
            if (entry.expiresAt <= now) this.remove(key);
        }
    }

    async begin(
        key: string,
        fingerprint: string,
        ttl: number
    ): Promise<IdempotencyBeginResult> {
        const now = Date.now();
        this.prune(now);

        const existing = this.entries.get(key);
        if (existing !== undefined) {
            if (existing.fingerprint !== fingerprint) {
                return { state: 'conflict' };
            }
            if (existing.state === 'pending') {
                return { state: 'pending' };
            }
            return {
                state: 'replay',
                response: existing.response!,
            };
        }

        const claim = crypto.randomUUID();
        this.entries.set(key, {
            fingerprint,
            claim,
            state: 'pending',
            expiresAt: now + ttl * 1000,
        });
        return { state: 'started', claim };
    }

    async complete(
        key: string,
        claim: string,
        response: IdempotencyStoredResponse,
        ttl: number
    ): Promise<void> {
        const entry = this.entries.get(key);
        if (entry?.claim !== claim || entry.state === 'complete') return;
        if (this.saved >= this.maxEntries) {
            for (const [oldKey, old] of this.entries) {
                if (old.state === 'complete') {
                    this.remove(oldKey);
                    break;
                }
            }
        }
        // Insert it again, so saved responses stay in the order they were saved.
        this.entries.delete(key);
        this.entries.set(key, {
            ...entry,
            state: 'complete',
            response,
            expiresAt: Date.now() + ttl * 1000,
        });
        this.saved++;
    }

    async release(key: string, claim: string): Promise<void> {
        if (this.entries.get(key)?.claim === claim) this.remove(key);
    }
}

/**
 * Configuration options for the idempotency plugin.
 */
export interface IdempotencyOptions {
    /**
     * Store used for pending and completed requests.
     * @default new MemoryIdempotencyStore()
     */
    store?: IdempotencyStore;

    /**
     * How long completed responses are kept, in seconds.
     * @default 86400 (24 hours)
     */
    ttl?: number;

    /**
     * Request header carrying the idempotency key.
     * @default 'Idempotency-Key'
     */
    header?: string;

    /**
     * Reject requests in `methods` that do not send the header with `400`.
     * @default false
     */
    required?: boolean;

    /**
     * HTTP methods that require an idempotency key.
     * @default ['POST', 'PATCH']
     */
    methods?: string[];

    /**
     * Returns the caller scope. The default uses `ctx.user` when an auth
     * plugin set it (its `id` or `sub` when present), otherwise a hash of the
     * `Authorization` and `X-API-Key` headers, together with the cookies.
     * Without a user or one of these two headers nothing is saved.
     */
    scope?: (ctx: BurgerContext) => string;

    /**
     * Maximum response body size stored, in bytes. Larger or streaming
     * responses pass through and release the key.
     * @default 1048576 (1 MB)
     */
    maxBodySize?: number;
}

/** A key this request claimed and has not saved or released yet. */
const claimed = new WeakMap<BurgerContext, { key: string; claim: string }>();

const encoder = new TextEncoder();

/**
 * Creates a plugin that makes requests idempotent. The first request with a
 * key runs; a repeat with the same key gets the saved response plus
 * `Idempotency-Replayed: true`. A different request with the same key gets
 * `422`, a repeat while the first one still runs gets `409`. 5xx responses are
 * not saved.
 *
 * @example
 * ```typescript
 * // src/plugins.ts
 * import { idempotency } from '../ecosystem/plugins/idempotency/idempotency';
 *
 * export default function (burger) {
 *     burger.usePlugin(idempotency());
 * }
 * ```
 */
export function idempotency(options: IdempotencyOptions = {}): Plugin {
    const {
        store = new MemoryIdempotencyStore(),
        ttl = 86400,
        header = 'Idempotency-Key',
        required = false,
        methods = ['POST', 'PATCH'],
        scope,
        maxBodySize = 1048576,
    } = options;

    if (
        typeof ttl !== 'number' ||
        !Number.isFinite(ttl) ||
        ttl <= 0
    ) {
        throw new Error(
            '[burger-api] idempotency() ttl must be a positive number of seconds.'
        );
    }
    if (typeof header !== 'string' || header.trim().length === 0) {
        throw new Error(
            '[burger-api] idempotency() header must be a non-empty header name.'
        );
    }
    if (
        typeof maxBodySize !== 'number' ||
        !Number.isFinite(maxBodySize) ||
        maxBodySize <= 0
    ) {
        throw new Error(
            '[burger-api] idempotency() maxBodySize must be a positive number of bytes.'
        );
    }
    if (
        !store ||
        typeof store.begin !== 'function' ||
        typeof store.complete !== 'function' ||
        typeof store.release !== 'function'
    ) {
        throw new Error(
            '[burger-api] idempotency() store must implement begin(key, fingerprint, ttl), complete(key, response, ttl) and release(key).'
        );
    }
    if (scope !== undefined && typeof scope !== 'function') {
        throw new Error(
            '[burger-api] idempotency() scope must be a function (ctx) => string.'
        );
    }
    if (!Array.isArray(methods)) {
        throw new Error(
            '[burger-api] idempotency() methods must be an array of HTTP method names.'
        );
    }
    const methodSet = new Set<string>();
    for (const method of methods) {
        if (typeof method !== 'string' || method.trim().length === 0) {
            throw new Error(
                '[burger-api] idempotency() methods must contain non-empty HTTP method names.'
            );
        }
        methodSet.add(method.trim().toUpperCase());
    }

    let warned = false;

    const release = async (ctx: BurgerContext): Promise<void> => {
        const owned = claimed.get(ctx);
        if (owned === undefined) return;
        claimed.delete(ctx);
        try {
            await store.release(owned.key, owned.claim);
        } catch (error) {
            console.error(
                '[burger-api/idempotency] could not release key:',
                error
            );
        }
    };

    const beforeRoute = async (
        ctx: BurgerContext
    ): Promise<ForwardHookResult> => {
        if (!methodSet.has(ctx.method.toUpperCase())) {
            return undefined;
        }

        const hasHeader = ctx.headers.has(header);
        if (!hasHeader) {
            if (required) {
                throw new HTTPError(
                    400,
                    `${header} header is required for idempotent requests`
                );
            }
            return undefined;
        }

        const rawKey = ctx.headers.get(header) ?? '';
        if (!isValidKey(rawKey)) {
            throw new HTTPError(
                400,
                `${header} must be 1 to 255 visible ASCII characters`
            );
        }

        const scopeValue = resolveScope(ctx, scope);
        if (scopeValue === undefined) {
            // Saving would hand this response to any other unknown caller.
            if (!warned) {
                warned = true;
                console.warn(
                    '[burger-api/idempotency] A request had an idempotency key, but nothing that tells callers apart, ' +
                        'so its response was not saved. Use an auth plugin or set the scope option.'
                );
            }
            return undefined;
        }
        const scopeDigest = await sha256Hex(scopeValue);
        const storeKey = `${scopeDigest}:${rawKey}`;

        const fingerprint = await fingerprintRequest(ctx);
        const outcome = await store.begin(storeKey, fingerprint, ttl);

        if (outcome.state === 'conflict') {
            throw new HTTPError(
                422,
                'Idempotency key was already used with a different request'
            );
        }
        if (outcome.state === 'pending') {
            throw new HTTPError(
                409,
                'A request with this idempotency key is still in progress',
                { headers: { 'Retry-After': '1' } }
            );
        }
        if (outcome.state === 'replay') {
            return replayResponse(outcome.response);
        }
        const { claim } = outcome;
        claimed.set(ctx, { key: storeKey, claim });

        return async (response: Response): Promise<Response> => {
            if (effectiveStatus(ctx, response) >= 500) return response;
            try {
                const saved = await captureResponse(ctx, response, maxBodySize);
                if (saved) {
                    await store.complete(storeKey, claim, saved, ttl);
                    claimed.delete(ctx);
                }
            } catch (error) {
                console.error(
                    '[burger-api/idempotency] could not save response:',
                    error
                );
            }
            return response;
        };
    };

    return {
        name: 'idempotency',
        hooks: {
            // Runs last for every response, also when the handler threw: a key
            // that was not saved must not stay claimed.
            onRequest: (ctx) => async (response) => {
                await release(ctx);
                return response;
            },
            beforeRoute,
        },
    };
}

function isValidKey(key: string): boolean {
    if (key.length < 1 || key.length > 255) return false;
    for (let i = 0; i < key.length; i++) {
        const code = key.charCodeAt(i);
        if (code < 0x21 || code > 0x7e) return false;
    }
    return true;
}

/** What identifies the caller, or undefined when nothing does. */
function resolveScope(
    ctx: BurgerContext,
    custom: ((ctx: BurgerContext) => string) | undefined
): string | undefined {
    if (custom) {
        const value = custom(ctx);
        if (typeof value !== 'string') {
            throw new Error(
                '[burger-api] idempotency() scope must return a string.'
            );
        }
        return `custom:${value}`;
    }

    if (ctx.user !== undefined && ctx.user !== null) {
        // Prefer the id: other fields, such as a token's expiry, change while
        // the user stays the same.
        const id = ctx.user.id ?? ctx.user.sub;
        return typeof id === 'string' || typeof id === 'number'
            ? `user-id:${typeof id}:${id}`
            : `user:${canonicalJson(ctx.user)}`;
    }

    const credentials = [
        ctx.headers.get('Authorization'),
        ctx.headers.get('X-API-Key'),
    ];
    // Cookies alone do not identify anyone: visitors can have the same ones, such
    // as `theme=dark`. Next to a key that many users share, they tell users apart.
    return credentials.some(Boolean)
        ? `headers:${JSON.stringify([...credentials, ctx.headers.get('Cookie')])}`
        : undefined;
}

async function fingerprintRequest(ctx: BurgerContext): Promise<string> {
    const url = new URL(ctx.url);
    const prefix = encoder.encode(
        `${ctx.method.toUpperCase()}\0${url.pathname}${url.search}\0`
    );
    const body = new Uint8Array(await ctx.arrayBuffer());
    const data = new Uint8Array(prefix.length + body.length);
    data.set(prefix, 0);
    data.set(body, prefix.length);

    const digest = await crypto.subtle.digest('SHA-256', data);
    return bytesToHex(new Uint8Array(digest));
}

async function sha256Hex(value: string): Promise<string> {
    const digest = await crypto.subtle.digest(
        'SHA-256',
        encoder.encode(value)
    );
    return bytesToHex(new Uint8Array(digest));
}

function bytesToHex(bytes: Uint8Array): string {
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
        hex += bytes[i]!.toString(16).padStart(2, '0');
    }
    return hex;
}

function canonicalJson(value: unknown): string {
    const seen = new WeakSet<object>();

    const normalize = (item: unknown): unknown => {
        if (item === null || item === undefined) return null;
        const type = typeof item;
        if (type === 'bigint' || type === 'function' || type === 'symbol') {
            return String(item);
        }
        if (type !== 'object') return item;

        const object = item as object;
        if (seen.has(object)) return '[Circular]';
        seen.add(object);

        let result: unknown;
        if (Array.isArray(item)) {
            result = item.map((entry) => normalize(entry));
        } else if (item instanceof Date) {
            result = item.toISOString();
        } else {
            const record: Record<string, unknown> = {};
            for (const key of Object.keys(item as Record<string, unknown>).sort()) {
                const entry = (item as Record<string, unknown>)[key];
                if (entry !== undefined) {
                    record[key] = normalize(entry);
                }
            }
            result = record;
        }

        seen.delete(object);
        return result;
    };

    return JSON.stringify(normalize(value)) ?? String(value);
}

function replayResponse(stored: IdempotencyStoredResponse): Response {
    const headers = new Headers();
    for (const [name, value] of stored.headers) {
        if (name.toLowerCase() === 'set-cookie') continue;
        headers.append(name, value);
    }
    headers.set('Idempotency-Replayed', 'true');

    const body = nullBodyStatus(stored.status) ? null : stored.body;
    try {
        return new Response(body as BodyInit | null, {
            status: stored.status,
            statusText: stored.statusText,
            headers,
        });
    } catch {
        // A custom store may hold an invalid status or headers; fail as a
        // generic server error instead of crashing the request.
        return new Response(null, {
            status: 500,
            statusText: 'Internal Server Error',
            headers: { 'Content-Type': 'application/problem+json' },
        });
    }
}

function nullBodyStatus(status: number): boolean {
    return (
        status === 204 ||
        status === 205 ||
        status === 304 ||
        (status >= 100 && status < 200)
    );
}

function effectiveStatus(ctx: BurgerContext, response: Response): number {
    if (response.status >= 400 || !ctx.hasSet()) return response.status;
    const status = ctx.set.status;
    return typeof status === 'number' ? status : response.status;
}

/** Mirrors the framework's `ctx.set` merge for the saved response copy. */
function applyContextSet(
    ctx: BurgerContext,
    stored: IdempotencyStoredResponse
): IdempotencyStoredResponse {
    if (!ctx.hasSet()) return stored;

    const status = effectiveStatus(ctx, {
        status: stored.status,
    } as Response);
    const merged = new Headers();
    for (const [name, value] of stored.headers) {
        if (name.toLowerCase() !== 'set-cookie') {
            merged.append(name, value);
        }
    }

    const setHeaders = ctx.set.headers;
    if (setHeaders instanceof Headers) {
        for (const [name, value] of setHeaders) {
            if (name.toLowerCase() !== 'set-cookie') {
                merged.set(name, value);
            }
        }
    } else if (setHeaders && typeof setHeaders === 'object') {
        for (const key of Object.keys(setHeaders)) {
            if (key.toLowerCase() === 'set-cookie') continue;
            const value = setHeaders[key];
            if (value === undefined) continue;
            if (Array.isArray(value)) {
                for (const item of value) merged.append(key, item);
            } else {
                merged.set(key, value);
            }
        }
    }

    const headers: [string, string][] = [];
    for (const [name, value] of merged) {
        if (name.toLowerCase() !== 'set-cookie') {
            headers.push([name, value]);
        }
    }

    return {
        status,
        statusText: stored.statusText,
        headers,
        body: nullBodyStatus(status) ? new Uint8Array(0) : stored.body,
    };
}

async function captureResponse(
    ctx: BurgerContext,
    response: Response,
    maxBodySize: number
): Promise<IdempotencyStoredResponse | null> {
    const headers: [string, string][] = [];
    for (const [name, value] of response.headers) {
        if (name.toLowerCase() === 'set-cookie') continue;
        headers.push([name, value]);
    }

    const contentType = (response.headers.get('Content-Type') ?? '').toLowerCase();
    if (
        contentType.startsWith('text/event-stream') ||
        contentType.startsWith('multipart/x-mixed-replace') ||
        response.headers.has('Transfer-Encoding')
    ) {
        return null;
    }

    const contentLength = response.headers.get('Content-Length');
    if (contentLength !== null) {
        if (!/^\d+$/.test(contentLength)) return null;
        if (Number(contentLength) > maxBodySize) return null;
    }

    let body = new Uint8Array(0);
    if (!nullBodyStatus(response.status) && response.body) {
        let clone: Response;
        try {
            clone = response.clone();
        } catch {
            return null;
        }
        if (!clone.body) return null;

        const reader = clone.body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (!value || value.byteLength === 0) continue;
                total += value.byteLength;
                if (total > maxBodySize) {
                    await reader.cancel().catch(() => {});
                    return null;
                }
                chunks.push(value);
            }
        } catch {
            await reader.cancel().catch(() => {});
            return null;
        }

        body = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
            body.set(chunk, offset);
            offset += chunk.byteLength;
        }
    }

    return applyContextSet(ctx, {
        status: response.status,
        statusText: response.statusText,
        headers,
        body,
    });
}
