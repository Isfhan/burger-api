/**
 * In-process test helper for BurgerAPI apps.
 *
 * `createTestApp(burger)` sends Requests through `fetchHandler()` with no
 * port: plain object bodies become JSON and every method returns a real
 * `Response`.
 */
import type { Burger } from '../index.js';

/** Request bodies accepted by the method helpers. */
export type TestBody = BodyInit | object | number | boolean;

/** The helper returned by {@link createTestApp}. */
export interface TestApp {
    /** Send a Request with full control over the method and init. */
    request(path: string, init?: RequestInit): Promise<Response>;
    /** Send a GET request. */
    get(path: string, init?: RequestInit): Promise<Response>;
    /** Send a POST request. Plain objects and arrays are sent as JSON. */
    post(path: string, body?: TestBody, init?: RequestInit): Promise<Response>;
    /** Send a PUT request. Plain objects and arrays are sent as JSON. */
    put(path: string, body?: TestBody, init?: RequestInit): Promise<Response>;
    /** Send a PATCH request. Plain objects and arrays are sent as JSON. */
    patch(path: string, body?: TestBody, init?: RequestInit): Promise<Response>;
    /** Send a DELETE request. Plain objects and arrays are sent as JSON. */
    delete(path: string, body?: TestBody, init?: RequestInit): Promise<Response>;
    /** Read a JSON Response, or send a GET request and read its JSON body. */
    json<T>(response: Response): Promise<T>;
    json<T>(path: string, init?: RequestInit): Promise<T>;
}

/** Bodies `fetch` accepts as they are. Everything else is sent as JSON. */
function isRawBody(body: TestBody): body is BodyInit {
    return (
        typeof body === 'string' ||
        body instanceof FormData ||
        body instanceof URLSearchParams ||
        body instanceof Blob ||
        body instanceof ReadableStream ||
        body instanceof ArrayBuffer ||
        ArrayBuffer.isView(body)
    );
}

function prepareBody(body: TestBody | undefined, init?: RequestInit): RequestInit {
    const out: RequestInit = { ...(init ?? {}) };
    if (body === undefined || body === null) return out;
    if (!isRawBody(body)) {
        try {
            out.body = JSON.stringify(body);
        } catch (cause) {
            throw new Error(
                '[burger-api] Test request body could not be converted to JSON. Pass a string, FormData or a JSON-serializable object.',
                { cause }
            );
        }
        const headers = new Headers(out.headers);
        if (!headers.has('content-type')) {
            headers.set('content-type', 'application/json');
        }
        out.headers = headers;
    } else {
        out.body = body;
    }
    return out;
}

/**
 * Creates an in-process test client for a Burger app (or a promise of one).
 * The app is prepared once through `fetchHandler()`; no port is opened.
 *
 * ```ts
 * import { createTestApp } from 'burger-api/testing';
 *
 * const app = createTestApp(burger);
 * const res = await app.post('/api/users', { name: 'Ada' });
 * const user = await app.json<{ id: string }>(res);
 * ```
 */
export function createTestApp(burger: Burger | Promise<Burger>): TestApp {
    let handlerPromise:
        | Promise<Awaited<ReturnType<Burger['fetchHandler']>>>
        | undefined;

    const getHandler = () => {
        if (!handlerPromise) {
            const pending = Promise.resolve(burger).then((app) =>
                app.fetchHandler()
            );
            handlerPromise = pending;
            // A failed startup must not stick; let the next call retry.
            pending.catch(() => {
                if (handlerPromise === pending) handlerPromise = undefined;
            });
        }
        return handlerPromise;
    };

    const request = async (
        path: string,
        init?: RequestInit
    ): Promise<Response> => {
        const handler = await getHandler();
        return handler(new Request(new URL(path, 'http://localhost').href, init));
    };

    const send = (
        method: string,
        path: string,
        body?: TestBody,
        init?: RequestInit
    ): Promise<Response> => {
        const prepared = prepareBody(body, init);
        return request(path, { ...prepared, method });
    };

    const json = <T>(
        target: string | Response,
        init?: RequestInit
    ): Promise<T> => {
        if (typeof target === 'string') {
            return request(target, init).then(
                (response) => response.json() as Promise<T>
            );
        }
        return target.json() as Promise<T>;
    };

    return {
        request,
        get: (path, init) => request(path, { ...(init ?? {}), method: 'GET' }),
        post: (path, body, init) => send('POST', path, body, init),
        put: (path, body, init) => send('PUT', path, body, init),
        patch: (path, body, init) => send('PATCH', path, body, init),
        delete: (path, body, init) => send('DELETE', path, body, init),
        json,
    };
}
