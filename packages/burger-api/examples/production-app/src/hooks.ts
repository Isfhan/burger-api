import type { BurgerContext } from 'burger-api';

const globalLogger = (ctx: BurgerContext) => {
    console.log(`[Logger] ${ctx.method} ${ctx.url}`);
    return undefined;
};

const authGuard = (ctx: BurgerContext) => {
    const authHeader = ctx.headers.get('authorization');
    if (!authHeader) {
        console.log('[Auth Guard] No auth header - allowing request for demo');
    }
    return undefined;
};

const rateLimiter = (ctx: BurgerContext) => {
    console.log('[Rate Limiter] Checking rate limits for:', ctx.url);
    return undefined;
};

// CORS headers: added to ctx.set.headers, applied to the response at the end.
const CORS_HEADERS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const corsHook = (ctx: BurgerContext) => {
    const headers = (ctx.set.headers ??= {});
    for (const [name, value] of Object.entries(CORS_HEADERS)) {
        if (headers instanceof Headers) headers.set(name, value);
        else headers[name] = value;
    }
};

export const beforeRoute = [globalLogger, corsHook, rateLimiter, authGuard];
