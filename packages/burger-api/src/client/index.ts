/**
 * TypeShake: the typed client for BurgerAPI apps, for browsers and any runtime
 * with `fetch`.
 *
 * `typeshake<Api>(baseUrl)` takes the `Api` type that
 * `burger-api generate client` writes. Paths, params, query, body and response
 * are then checked against the route schemas. This file must not import server
 * code: it ends up in frontend bundles.
 */
import type { ApiClient } from './types.js';

export type {
    ApiBody,
    ApiClient,
    ApiData,
    ApiFailure,
    ApiResult,
    ApiRoute,
    ApiSuccess,
    ProblemDetails,
} from './types.js';

type HeadersInput = NonNullable<RequestInit['headers']>;

/** Options for {@link typeshake}. */
export interface ClientOptions {
    /**
     * Headers for every request. Pass a function to read a value that
     * changes, like a login token.
     */
    headers?: HeadersInput | (() => HeadersInput | Promise<HeadersInput>);
    /** Other `fetch` options for every request, like `credentials`. */
    init?: Omit<RequestInit, 'method' | 'body' | 'headers' | 'signal'>;
    /** Replaces the global `fetch`, for example in tests. */
    fetch?: (url: string, init: RequestInit) => Promise<Response>;
}

/** The untyped view of `RequestOptions` used at runtime. */
interface AnyOptions {
    params?: Record<string, unknown>;
    wildcardParams?: readonly unknown[];
    query?: Record<string, unknown>;
    headers?: Record<string, unknown>;
    body?: unknown;
    form?: Record<string, unknown>;
    signal?: AbortSignal;
    init?: RequestInit;
}

/** One value as text, for the URL, a header or a form field. */
function toText(value: unknown, name: string): string {
    if (value instanceof Date) return value.toISOString();
    if (value === null || typeof value === 'object') {
        throw new TypeError(
            `[burger-api] "${name}" must be a string, number, boolean or Date. Send objects in the body.`
        );
    }
    return String(value);
}

function encodeSegment(value: unknown, name: string): string {
    const text = value === undefined ? '' : toText(value, name);
    // An empty part, "." or ".." would change which route the URL points to,
    // and URL parsers also resolve the encoded form of the dots.
    if (text === '' || text === '.' || text === '..') {
        throw new TypeError(
            `[burger-api] Path param "${name}" cannot be ${text === '' ? 'empty' : `"${text}"`}.`
        );
    }
    return encodeURIComponent(text);
}

function buildPath(path: string, options: AnyOptions): string {
    const segments = path.split('/');
    for (let i = 0; i < segments.length; i++) {
        const segment = segments[i]!;
        if (segment === '*') {
            const parts = options.wildcardParams ?? [];
            if (parts.length === 0) {
                throw new TypeError(
                    `[burger-api] "${path}" needs wildcardParams with at least one item.`
                );
            }
            segments[i] = parts
                .map((part) => encodeSegment(part, 'wildcardParams'))
                .join('/');
        } else if (segment.startsWith(':')) {
            const name = segment.slice(1);
            segments[i] = encodeSegment(options.params?.[name], name);
        }
    }
    return segments.join('/');
}

/** Calls `add` for each value. Arrays repeat the key; empty values are left out. */
function eachField(
    fields: Record<string, unknown>,
    add: (name: string, value: unknown) => void
): void {
    for (const [name, value] of Object.entries(fields)) {
        for (const item of Array.isArray(value) ? value : [value]) {
            if (item !== undefined && item !== null) add(name, item);
        }
    }
}

function buildQuery(query: Record<string, unknown> | undefined): string {
    if (!query) return '';
    const search = new URLSearchParams();
    eachField(query, (name, value) => search.append(name, toText(value, name)));
    const text = search.toString();
    return text ? `?${text}` : '';
}

function buildForm(form: Record<string, unknown>): FormData {
    const data = new FormData();
    eachField(form, (name, value) => {
        if (value instanceof Blob) data.append(name, value);
        else data.append(name, toText(value, name));
    });
    return data;
}

/** Bodies `fetch` sends as they are. Everything else is sent as JSON. */
function isRawBody(body: unknown): body is NonNullable<RequestInit['body']> {
    return (
        body instanceof FormData ||
        body instanceof URLSearchParams ||
        body instanceof Blob ||
        body instanceof ReadableStream ||
        body instanceof ArrayBuffer ||
        ArrayBuffer.isView(body)
    );
}

/**
 * Reads a JSON or text body. Anything else (files, event streams) stays
 * unread in `response`.
 */
async function readBody(response: Response): Promise<unknown> {
    const type = (response.headers.get('content-type') ?? '')
        .split(';')[0]!
        .trim()
        .toLowerCase();
    const isJson = type === 'application/json' || type.endsWith('+json');
    // In-process responses with a string body carry no content type.
    const isText =
        type === '' ||
        (type.startsWith('text/') && type !== 'text/event-stream');
    if (!isJson && !isText) return undefined;
    const text = await response.text();
    if (text === '' && !type.startsWith('text/')) return undefined;
    if (!isJson) return text;
    try {
        return JSON.parse(text);
    } catch (cause) {
        if (!response.ok) return text;
        throw new Error(
            `[burger-api] ${response.url || 'The server'} sent a body that is not valid JSON.`,
            { cause }
        );
    }
}

/**
 * Creates a typed client.
 *
 * ```ts
 * import { typeshake } from 'burger-api/client';
 * import type { Api } from '../../api/src/client.gen';
 *
 * const api = typeshake<Api>('http://localhost:4000');
 * const { data, error } = await api.get('/api/users/:id', {
 *     params: { id: '1' },
 * });
 * ```
 *
 * A response with an error status does not throw: it comes back as `error`.
 * A request that gets no response (network down, aborted) throws, like `fetch`.
 *
 * @param baseUrl - where the API runs. Use `''` for the same origin.
 */
export function typeshake<TApi>(
    baseUrl: string,
    client: ClientOptions = {}
): ApiClient<TApi> {
    const base = baseUrl.replace(/\/+$/, '');

    const send = async (
        method: string,
        path: string,
        options: AnyOptions = {}
    ) => {
        const url = base + buildPath(path, options) + buildQuery(options.query);

        const headers = new Headers(
            typeof client.headers === 'function'
                ? await client.headers()
                : client.headers
        );
        for (const [name, value] of Object.entries(options.headers ?? {})) {
            if (value !== undefined && value !== null) {
                headers.set(name, toText(value, name));
            }
        }

        const init: RequestInit = {
            ...client.init,
            ...options.init,
            method,
            headers,
        };
        if (options.signal) init.signal = options.signal;
        if (options.form !== undefined) {
            init.body = buildForm(options.form);
        } else if (isRawBody(options.body)) {
            init.body = options.body;
        } else if (options.body !== undefined) {
            init.body = JSON.stringify(options.body);
            if (!headers.has('content-type')) {
                headers.set('content-type', 'application/json');
            }
        }

        // Looked up per request, so a replaced global `fetch` is used too.
        const response = client.fetch
            ? await client.fetch(url, init)
            : await fetch(url, init);
        const { ok, status } = response;
        const body = await readBody(response);
        if (ok) return { ok, status, data: body, response };
        // An error page from a proxy is not JSON: keep the promised shape.
        const error =
            typeof body === 'object' && body !== null
                ? body
                : {
                      title: response.statusText || 'Request failed',
                      status,
                      ...(body ? { detail: String(body) } : {}),
                  };
        return { ok, status, error, response };
    };

    const method =
        (name: string) =>
        (path: string, options?: AnyOptions): Promise<unknown> =>
            send(name, path, options);

    return {
        get: method('GET'),
        post: method('POST'),
        put: method('PUT'),
        patch: method('PATCH'),
        delete: method('DELETE'),
    } as unknown as ApiClient<TApi>;
}
