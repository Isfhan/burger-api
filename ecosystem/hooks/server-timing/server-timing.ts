import type { BurgerContext, ForwardHookResult } from 'burger-api';

/**
 * Configuration options for the server timing hook.
 */
export interface ServerTimingOptions {
    /**
     * Whether to record timings for a request. A function is called with the
     * request context for each request.
     * @default true
     */
    enabled?: boolean | ((ctx: BurgerContext) => boolean);
}

interface StartedSpan {
    at: number;
    description?: string;
}

interface TimingMetric {
    name: string;
    duration: number;
    description?: string;
}

interface TimingState {
    startedAt: number;
    metrics: TimingMetric[];
    active: Map<string, StartedSpan[]>;
}

// Per-request state; entries disappear when the context is collected.
const states = new WeakMap<BurgerContext, TimingState>();

/**
 * Creates an `onRequest` hook that adds a `Server-Timing` response header with
 * the request's `total` duration and any named spans recorded through
 * {@link startTime}, {@link endTime} and {@link timing}.
 *
 * Wire it into `onRequest` so the header is also added to `404`, `405`,
 * validation error and `onError` responses.
 *
 * @param options - Configuration options for server timings
 * @returns A hook function that adds the `Server-Timing` header
 *
 * @example
 * ```typescript
 * export const onRequest = [serverTiming()];
 * ```
 */
export function serverTiming(
    options: ServerTimingOptions = {}
): (ctx: BurgerContext) => ForwardHookResult {
    const { enabled = true } = options;

    return (ctx: BurgerContext): ForwardHookResult => {
        const active = typeof enabled === 'function' ? enabled(ctx) : enabled;
        if (!active) {
            return undefined;
        }

        const state: TimingState = {
            startedAt: now(),
            metrics: [],
            active: new Map(),
        };
        states.set(ctx, state);

        return (response: Response): Response => {
            const total = Math.max(0, now() - state.startedAt);
            const parts: string[] = [`total;dur=${formatDuration(total)}`];

            for (let i = 0; i < state.metrics.length; i++) {
                parts.push(formatMetric(state.metrics[i]!));
            }

            const headers = new Headers(response.headers);
            const existing = headers.get('Server-Timing');
            const value = parts.join(', ');
            headers.set(
                'Server-Timing',
                existing ? `${existing}, ${value}` : value
            );

            return new Response(response.body, {
                status: response.status,
                statusText: response.statusText,
                headers,
            });
        };
    };
}

/**
 * Starts a named span for the current request. Call {@link endTime} with the
 * same name to record it. Does nothing when the hook is not active for the
 * request.
 *
 * @param ctx - The request context
 * @param name - Metric name, sanitized to a valid token in the header
 * @param description - Optional description, quoted and escaped in the header
 */
export function startTime(
    ctx: BurgerContext,
    name: string,
    description?: string
): void {
    const state = states.get(ctx);
    if (!state) {
        return;
    }

    const span: StartedSpan = { at: now(), description };
    const stack = state.active.get(name);
    if (stack) {
        stack.push(span);
    } else {
        state.active.set(name, [span]);
    }
}

/**
 * Ends a span started with {@link startTime} and records its duration.
 * Does nothing when there is no matching start or the hook is not active.
 *
 * @param ctx - The request context
 * @param name - The name passed to {@link startTime}
 */
export function endTime(ctx: BurgerContext, name: string): void {
    const state = states.get(ctx);
    if (!state) {
        return;
    }

    const stack = state.active.get(name);
    if (!stack || stack.length === 0) {
        return;
    }

    const span = stack.pop()!;
    if (stack.length === 0) {
        state.active.delete(name);
    }

    state.metrics.push({
        name,
        duration: Math.max(0, now() - span.at),
        description: span.description,
    });
}

/**
 * Times a sync or async function as a named span and returns its result or
 * rethrows its error. The span is recorded even when the function throws or
 * rejects. When timings are not active, the function still runs normally.
 *
 * @param ctx - The request context
 * @param name - Metric name, sanitized to a valid token in the header
 * @param fn - Function to time
 * @returns The function's return value
 */
export function timing<T>(ctx: BurgerContext, name: string, fn: () => T): T {
    if (!states.has(ctx)) {
        return fn();
    }

    startTime(ctx, name);
    try {
        const result = fn();
        if (isThenable(result)) {
            return Promise.resolve(result).then(
                (value) => {
                    endTime(ctx, name);
                    return value;
                },
                (error: unknown) => {
                    endTime(ctx, name);
                    throw error;
                }
            ) as unknown as T;
        }
        endTime(ctx, name);
        return result;
    } catch (error) {
        endTime(ctx, name);
        throw error;
    }
}

function now(): number {
    return performance.now();
}

function formatDuration(ms: number): string {
    if (!Number.isFinite(ms) || ms < 0) {
        return '0.00';
    }
    return ms.toFixed(2);
}

function formatMetric(metric: TimingMetric): string {
    let out = `${sanitizeMetricName(metric.name)};dur=${formatDuration(metric.duration)}`;
    if (metric.description !== undefined) {
        out += `;desc="${escapeDescription(metric.description)}"`;
    }
    return out;
}

function sanitizeMetricName(name: string): string {
    const input = typeof name === 'string' ? name : String(name);
    let out = '';
    for (const ch of input) {
        out += TOKEN_CHAR.test(ch) ? ch : '-';
    }
    return out.length > 0 ? out : 'metric';
}

function escapeDescription(description: string): string {
    const input =
        typeof description === 'string' ? description : String(description);
    let out = '';
    for (const ch of input) {
        const code = ch.codePointAt(0)!;
        if (ch === '"' || ch === '\\') {
            out += `\\${ch}`;
        } else if (code < 0x20 || code === 0x7f || code > 0xff) {
            out += ' ';
        } else {
            out += ch;
        }
    }
    return out;
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
    return (
        value !== null &&
        (typeof value === 'object' || typeof value === 'function') &&
        typeof (value as { then?: unknown }).then === 'function'
    );
}

const TOKEN_CHAR = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]$/;
