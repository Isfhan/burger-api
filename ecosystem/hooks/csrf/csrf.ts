import { HTTPError } from 'burger-api';
import type { BurgerContext, ForwardHookResult } from 'burger-api';

/**
 * Configuration options for the CSRF hook.
 */
export interface CsrfOptions {
    /**
     * Origin or origins that state-changing requests are allowed to come from
     * in addition to the request's own origin. A function receives the
     * request's `Origin` header value and the request context.
     */
    origin?:
        | string
        | string[]
        | ((origin: string, ctx: BurgerContext) => boolean);

    /**
     * Skip the check for selected requests.
     */
    skip?: (ctx: BurgerContext) => boolean;
}

/**
 * Creates an `onRequest` hook that rejects cross-site state-changing requests
 * with `403`. Safe methods (`GET`, `HEAD`, `OPTIONS`) pass.
 *
 * @param options - Configuration options for the CSRF check
 * @returns A hook function that enforces CSRF checks
 *
 * @example
 * ```typescript
 * export const onRequest = [csrf()];
 *
 * // Behind a TLS proxy, list the public origin explicitly.
 * export const onRequest = [
 *   csrf({ origin: 'https://app.example.com' }),
 * ];
 * ```
 */
export function csrf(
    options: CsrfOptions = {}
): (ctx: BurgerContext) => ForwardHookResult {
    const { origin, skip } = options;

    let allowedOrigins: Set<string> | undefined;
    let originMatcher:
        | ((origin: string, ctx: BurgerContext) => boolean)
        | undefined;

    if (typeof origin === 'function') {
        originMatcher = origin;
    } else if (typeof origin === 'string') {
        allowedOrigins = new Set([parseConfiguredOrigin(origin)]);
    } else if (Array.isArray(origin)) {
        allowedOrigins = new Set();
        for (const entry of origin) {
            if (typeof entry !== 'string') {
                throw new Error(
                    '[burger-api] csrf() origin entries must be origin strings like "https://example.com".'
                );
            }
            allowedOrigins.add(parseConfiguredOrigin(entry));
        }
    } else if (origin !== undefined) {
        throw new Error(
            '[burger-api] csrf() origin must be a string, an array of strings, or a function. ' +
                'Use an origin such as "https://example.com".'
        );
    }

    return (ctx: BurgerContext): ForwardHookResult => {
        if (skip && skip(ctx)) {
            return undefined;
        }

        const method = ctx.method.toUpperCase();
        if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
            return undefined;
        }

        const originHeader = ctx.headers.get('Origin');
        const hasOrigin = originHeader !== null;
        const rawOrigin = originHeader?.trim() ?? '';

        // An explicit "null" or empty Origin is never allowed.
        if (hasOrigin && (!rawOrigin || rawOrigin.toLowerCase() === 'null')) {
            throw forbidden();
        }

        const siteHeader = ctx.headers.get('Sec-Fetch-Site');
        const site =
            siteHeader === null ? null : siteHeader.trim().toLowerCase();

        if (site === 'same-origin' || site === 'none') {
            return undefined;
        }

        if (hasOrigin) {
            if (
                isAllowedOrigin(
                    rawOrigin,
                    ctx,
                    allowedOrigins,
                    originMatcher,
                    // The browser already said this is not same-origin. Behind
                    // a TLS proxy the request URL is http, so comparing here
                    // would accept the http version of the site.
                    site === null
                )
            ) {
                return undefined;
            }
            throw forbidden();
        }

        // Sec-Fetch-Site is present but not same-origin or none, and there is
        // no Origin to check against the allow list.
        if (site !== null) {
            throw forbidden();
        }

        // Neither header is present. Non-browser clients without cookies pass.
        if (ctx.headers.has('Cookie')) {
            throw new HTTPError(
                403,
                'CSRF check failed: a request with cookies needs an Origin or Sec-Fetch-Site header'
            );
        }

        return undefined;
    };
}

function forbidden(): HTTPError {
    return new HTTPError(
        403,
        'CSRF check failed: request origin is not allowed'
    );
}

function isAllowedOrigin(
    rawOrigin: string,
    ctx: BurgerContext,
    allowedOrigins: Set<string> | undefined,
    originMatcher:
        | ((origin: string, ctx: BurgerContext) => boolean)
        | undefined,
    allowRequestOrigin: boolean
): boolean {
    const canonical = parseOrigin(rawOrigin);
    if (canonical === null) {
        return false;
    }

    if (allowedOrigins && allowedOrigins.has(canonical)) {
        return true;
    }

    if (allowRequestOrigin && canonical === requestOrigin(ctx)) {
        return true;
    }

    if (originMatcher) {
        try {
            return originMatcher(rawOrigin, ctx) === true;
        } catch {
            return false;
        }
    }

    return false;
}

function requestOrigin(ctx: BurgerContext): string | null {
    try {
        const url = new URL(ctx.url);
        return url.origin === 'null' ? null : url.origin;
    } catch {
        return null;
    }
}

function parseConfiguredOrigin(value: string): string {
    const parsed = parseOrigin(value);
    if (parsed === null) {
        throw new Error(
            `[burger-api] csrf() invalid origin ${JSON.stringify(value)}. ` +
                'Use an origin with scheme and host, for example "https://example.com".'
        );
    }
    return parsed;
}

function parseOrigin(value: string): string | null {
    const trimmed = value.trim();
    if (!trimmed || trimmed.toLowerCase() === 'null') {
        return null;
    }

    let url: URL;
    try {
        url = new URL(trimmed);
    } catch {
        return null;
    }

    if (url.origin === 'null') {
        return null;
    }
    if (url.username || url.password || url.search || url.hash) {
        return null;
    }
    if (url.pathname !== '/' && url.pathname !== '') {
        return null;
    }

    return url.origin;
}
