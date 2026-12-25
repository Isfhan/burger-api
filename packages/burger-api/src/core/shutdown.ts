import type { ServerOptions } from '../types/index.js';
import { isDevelopmentEnv } from '../utils/env.js';

/** Parsed `shutdown` option, in milliseconds. */
export interface ShutdownTimes {
    timeoutMs: number;
    delayMs: number;
}

/** Seconds. Short in dev, where an open stream would hold up every restart. */
const defaultTimeout = (): number => (isDevelopmentEnv() ? 1 : 10);

export const defaultShutdown = (): ShutdownTimes => ({
    timeoutMs: defaultTimeout() * 1000,
    delayMs: 0,
});

/** Validates the `shutdown` option. `false` means: do not handle signals. */
export function parseShutdown(
    value: ServerOptions['shutdown']
): ShutdownTimes | false {
    if (value === undefined) return defaultShutdown();
    if (value === false) return false;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error(
            `[burger-api] Invalid shutdown option ${JSON.stringify(value)}. Use false or { timeout?: seconds, delay?: seconds }.`
        );
    }
    const seconds = (name: 'timeout' | 'delay', fallback: number): number => {
        const given = value[name] ?? fallback;
        if (typeof given !== 'number' || !Number.isFinite(given) || given < 0) {
            throw new Error(
                `[burger-api] Invalid shutdown.${name} ${JSON.stringify(given)}. Use a number of seconds, 0 or more.`
            );
        }
        return given * 1000;
    };
    return { timeoutMs: seconds('timeout', defaultTimeout()), delayMs: seconds('delay', 0) };
}

/** Waits for `work`, at most `ms`. Returns false when time ran out. */
export async function finishesWithin(
    work: Promise<unknown>,
    ms: number
): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            work.then(() => true),
            new Promise<false>((resolve) => {
                timer = setTimeout(() => resolve(false), ms);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

const SIGNALS = ['SIGTERM', 'SIGINT'] as const;

/** The apps to stop on a signal. One handler serves all of them. */
const running = new Set<() => Promise<boolean>>();
let signalled = false;

function onSignal(signal: (typeof SIGNALS)[number]): void {
    // The program handles this signal itself. Exiting here could cut off its
    // own cleanup, so it stays in charge and can call `burger.stop()`.
    if (process.listeners(signal).some((listener) => listener !== onSignal)) {
        return;
    }
    if (signalled) process.exit(1);
    signalled = true;
    void Promise.all([...running].map((stop) => stop())).then(
        (results) => process.exit(results.every(Boolean) ? 0 : 1),
        (error) => {
            console.error('[burger-api] Shutdown failed:', error);
            process.exit(1);
        }
    );
}

/**
 * Calls `stop` on SIGTERM and SIGINT, then exits: 0 when it resolved to true,
 * else 1. A second signal exits at once. Returns a function that undoes this.
 */
export function stopOnSignal(stop: () => Promise<boolean>): () => void {
    if (typeof process === 'undefined' || typeof process.on !== 'function') {
        return () => {};
    }
    if (running.size === 0) {
        for (const signal of SIGNALS) process.on(signal, onSignal);
    }
    running.add(stop);
    return () => {
        if (!running.delete(stop) || running.size > 0) return;
        for (const signal of SIGNALS) process.removeListener(signal, onSignal);
    };
}
