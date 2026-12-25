import http from 'node:http';
import type { Server } from 'node:http';
import { WebSocketServer } from 'ws';
import { toFetchHandler, setRequestIP } from 'burger-api';
import type { Burger, ShutdownOptions } from 'burger-api';
import { sendWebResponse, toWebRequest, InvalidHostError } from './bridge.js';

export { toWebRequest, sendWebResponse } from './bridge.js';

export interface ServeOptions {
    /** Port to listen on. Defaults to `3000`. */
    port?: number;
    /** Hostname to bind to. Defaults to Node's own default (all interfaces). */
    hostname?: string;
    /**
     * Graceful shutdown timing in seconds. `false` installs no signal
     * handlers. Defaults: timeout 10, delay 0.
     */
    shutdown?: false | ShutdownOptions;
}

interface ShutdownConfig {
    timeoutMs: number;
    delayMs: number;
}

function parseShutdownOption(
    value: ServeOptions['shutdown']
): ShutdownConfig | false {
    if (value === false) return false;
    if (value === undefined) return { timeoutMs: 10_000, delayMs: 0 };
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error(
            `[burger-api] Invalid shutdown option ${JSON.stringify(value)}. Use false or { timeout?: seconds, delay?: seconds }.`
        );
    }
    const timeout = value.timeout ?? 10;
    const delay = value.delay ?? 0;
    if (
        typeof timeout !== 'number' ||
        !Number.isFinite(timeout) ||
        timeout < 0
    ) {
        throw new Error(
            `[burger-api] Invalid shutdown.timeout ${JSON.stringify(timeout)}. Use a non-negative number of seconds.`
        );
    }
    if (typeof delay !== 'number' || !Number.isFinite(delay) || delay < 0) {
        throw new Error(
            `[burger-api] Invalid shutdown.delay ${JSON.stringify(delay)}. Use a non-negative number of seconds.`
        );
    }
    return { timeoutMs: timeout * 1000, delayMs: delay * 1000 };
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Serves a burger-api app on plain Node.js: bridges `node:http` to the
 * app's Fetch handler and wires WebSocket routes automatically via the
 * `ws` package. Apps with no WebSocket routes get a plain HTTP server.
 *
 * Returns the underlying `http.Server` synchronously; `.listen()` runs
 * once route processing (and WebSocket wiring) is ready, so a request
 * can't arrive before the app is.
 *
 * On SIGTERM or SIGINT the server stops accepting connections, lets running
 * requests finish, closes open WebSockets with code 1001, runs the app's
 * service cleanup through `app.stop()`, then exits with code 0. A timeout
 * forces connections closed and exits 1. A second signal exits at once.
 *
 * @example
 * ```ts
 * import { serve } from '@burger-api/node-server';
 * import { Burger } from 'burger-api';
 *
 * const app = new Burger({ apiRoutes });
 * serve(app, { port: 3000 });
 * ```
 */
export function serve(app: Burger, options: ServeOptions = {}): Server {
    const shutdownConfig = parseShutdownOption(options.shutdown);
    const fetchHandler = toFetchHandler(app);
    let shuttingDown = false;
    let wsBridge: ReturnType<Burger['createNodeWsBridge']> | undefined;

    const server = http.createServer((req, res) => {
        void (async () => {
            try {
                const request = toWebRequest(req, res);
                // Expose the peer address as ctx.ip (native on Bun).
                if (req.socket.remoteAddress) {
                    setRequestIP(request, req.socket.remoteAddress);
                }
                const response = await fetchHandler(request);
                await sendWebResponse(res, response);
            } catch (err) {
                if (err instanceof InvalidHostError) {
                    res.statusCode = 400;
                    res.end('Bad Request');
                    return;
                }
                console.error('[@burger-api/node-server] request error:', err);
                if (!res.headersSent) res.statusCode = 500;
                res.end('Internal Server Error');
            }
        })();
    });

    const signalHandlers: Array<{
        signal: 'SIGTERM' | 'SIGINT';
        handler: () => void;
    }> = [];

    const removeSignalHandlers = (): void => {
        if (signalHandlers.length === 0) return;
        if (
            typeof process !== 'undefined' &&
            typeof process.removeListener === 'function'
        ) {
            for (const { signal, handler } of signalHandlers) {
                process.removeListener(signal, handler);
            }
        }
        signalHandlers.length = 0;
    };

    server.on('close', removeSignalHandlers);

    let idleTimer: ReturnType<typeof setInterval> | undefined;

    const closeServerGracefully = (): Promise<void> => {
        return new Promise<void>((resolve) => {
            let done = false;
            const finish = (): void => {
                if (done) return;
                done = true;
                if (idleTimer !== undefined) {
                    clearInterval(idleTimer);
                    idleTimer = undefined;
                }
                resolve();
            };
            try {
                server.close(() => finish());
            } catch {
                finish();
            }
            const closeIdle = (): void => {
                try {
                    server.closeIdleConnections?.();
                } catch {
                    // Server already closed.
                }
            };
            closeIdle();
            idleTimer = setInterval(closeIdle, 20);
            idleTimer.unref?.();
            try {
                wsBridge?.close?.(1001, 'Going Away');
            } catch {
                // No WebSocket bridge or already closed.
            }
        });
    };

    const runShutdown = async (): Promise<number> => {
        app.markStopping();
        const config =
            shutdownConfig === false
                ? { timeoutMs: 10_000, delayMs: 0 }
                : shutdownConfig;
        let timedOut = false;
        let forceDone = false;

        const forceClose = (): void => {
            if (forceDone) return;
            forceDone = true;
            try {
                server.close();
            } catch {
                // Already closing or closed.
            }
            try {
                server.closeIdleConnections?.();
            } catch {
                // Server already closed.
            }
            try {
                server.closeAllConnections?.();
            } catch {
                // Server already closed.
            }
            try {
                wsBridge?.close?.(1001, 'Going Away');
            } catch {
                // Already closed.
            }
            if (idleTimer !== undefined) {
                clearInterval(idleTimer);
                idleTimer = undefined;
            }
        };

        let resolveTimeout!: () => void;
        const timeout = new Promise<'timeout'>((resolve) => {
            resolveTimeout = () => resolve('timeout');
        });
        const timer = setTimeout(() => {
            timedOut = true;
            forceClose();
            resolveTimeout();
        }, config.timeoutMs);

        const sequence = (async (): Promise<'done'> => {
            if (config.delayMs > 0) {
                await sleep(config.delayMs);
            }
            if (timedOut) return 'done';
            await closeServerGracefully();
            if (timedOut) return 'done';
            await app.stop();
            return 'done';
        })();
        sequence.catch(() => {});
        try {
            await Promise.race([sequence, timeout]);
        } finally {
            clearTimeout(timer);
        }
        if (timedOut) {
            forceClose();
            return 1;
        }
        return 0;
    };

    // Installed before eager bootstrap: a signal can never wait on a server
    // that has not finished starting.
    if (
        shutdownConfig !== false &&
        typeof process !== 'undefined' &&
        typeof process.on === 'function'
    ) {
        let signalled = false;
        for (const signal of ['SIGTERM', 'SIGINT'] as const) {
            const handler = () => {
                if (signalled) {
                    process.exit(1);
                }
                signalled = true;
                shuttingDown = true;
                runShutdown()
                    .then((code) => {
                        removeSignalHandlers();
                        process.exit(code);
                    })
                    .catch((error) => {
                        console.error(
                            '[@burger-api/node-server] Shutdown failed:',
                            error
                        );
                        process.exit(1);
                    });
            };
            process.on(signal, handler);
            signalHandlers.push({ signal, handler });
        }
    }

    // `fetchHandler()` lazily processes routes on first run. Trigger it
    // first so `createNodeWsBridge()` has what it needs, and so the server
    // doesn't listen before the app is ready.
    void app
        .fetchHandler()
        .then(() => {
            try {
                wsBridge = app.createNodeWsBridge({ WebSocketServer });
                server.on('upgrade', (req, socket, head) => {
                    void wsBridge!.handleUpgrade(req, socket, head);
                });
            } catch {
                // No WebSocket routes: createNodeWsBridge() throws. Expected.
            }
        })
        .finally(() => {
            if (shuttingDown) return;
            server.listen(options.port ?? 3000, options.hostname);
        });

    return server;
}
