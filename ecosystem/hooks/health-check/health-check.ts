import type { BurgerContext, ForwardHookResult } from 'burger-api';

/**
 * Configuration options for the health check hook.
 */
export interface HealthCheckOptions {
    /**
     * Path for the live endpoint.
     * @default '/livez'
     */
    live?: string;

    /**
     * Path for the ready endpoint.
     * @default '/readyz'
     */
    ready?: string;

    /**
     * Named readiness checks. Each receives the request context and returns
     * true when healthy. A throw, rejection or timeout counts as failed.
     */
    checks?: Record<string, (ctx: BurgerContext) => boolean | Promise<boolean>>;

    /**
     * Per-check timeout in milliseconds.
     * @default 5000
     */
    timeout?: number;
}

/**
 * Creates an onRequest hook that serves liveness and readiness endpoints.
 *
 * Live always returns 200. Ready returns 200 only when every check passes and
 * the app is not stopping; otherwise 503. Check names and ok/fail are listed
 * in the JSON body, never error text. GET and HEAD only.
 *
 * @example
 * ```typescript
 * // src/hooks.ts
 * export const onRequest = [
 *     healthCheck({
 *         checks: {
 *             db: async () => db.ping(),
 *         },
 *     }),
 * ];
 * ```
 */
export function healthCheck(
    options: HealthCheckOptions = {}
): (ctx: BurgerContext) => Promise<ForwardHookResult> | ForwardHookResult {
    const {
        live = '/livez',
        ready = '/readyz',
        checks = {},
        timeout = 5000,
    } = options;

    if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0) {
        throw new Error(
            `[burger-api] Invalid healthCheck timeout ${JSON.stringify(timeout)}. Use a positive number of milliseconds.`
        );
    }

    const names = Object.keys(checks);

    return async (ctx: BurgerContext): Promise<ForwardHookResult> => {
        const pathname = new URL(ctx.url).pathname;
        if (pathname !== live && pathname !== ready) return undefined;

        if (ctx.method !== 'GET' && ctx.method !== 'HEAD') {
            return new Response('Method Not Allowed', {
                status: 405,
                headers: {
                    Allow: 'GET, HEAD',
                    'Cache-Control': 'no-store',
                },
            });
        }

        if (pathname === live) {
            return jsonResponse(ctx, { status: 'ok', checks: {} }, 200);
        }

        const outcomes = await Promise.all(
            names.map(async (name) => {
                const check = checks[name]!;
                let ok = false;
                try {
                    ok = (await withTimeout(check, ctx, timeout)) === true;
                } catch {
                    ok = false;
                }
                return [name, ok] as const;
            })
        );

        const results: Record<string, 'ok' | 'fail'> = {};
        let readyOk = ctx.isStopping !== true;
        for (const [name, ok] of outcomes) {
            results[name] = ok ? 'ok' : 'fail';
            if (!ok) readyOk = false;
        }

        return jsonResponse(
            ctx,
            { status: readyOk ? 'ok' : 'fail', checks: results },
            readyOk ? 200 : 503
        );
    };
}

function withTimeout(
    check: (ctx: BurgerContext) => boolean | Promise<boolean>,
    ctx: BurgerContext,
    timeoutMs: number
): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (value: boolean): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(value);
        };
        const timer = setTimeout(() => finish(false), timeoutMs);
        Promise.resolve()
            .then(() => check(ctx))
            .then(
                (value) => finish(value === true),
                () => finish(false)
            );
    });
}

function jsonResponse(
    ctx: BurgerContext,
    body: unknown,
    status: number
): Response {
    if (ctx.method === 'HEAD') {
        return new Response(null, {
            status,
            headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': 'no-store',
            },
        });
    }
    return Response.json(body, {
        status,
        headers: { 'Cache-Control': 'no-store' },
    });
}
