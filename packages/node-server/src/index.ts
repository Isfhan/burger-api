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
     * How the server stops on SIGTERM and SIGINT, in seconds. Defaults to the
     * app's own `shutdown` option (timeout 10, delay 0). `false` leaves the
     * signals alone.
     */
    shutdown?: false | ShutdownOptions;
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
 * On SIGTERM or SIGINT, and on `app.stop()`, it stops accepting connections,
 * lets running requests finish and cleans up services.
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
    const fetchHandler = toFetchHandler(app);
    let stopped = false;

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

    /** Closes the server. `force` also cuts off running requests. */
    const stop = (force = false): Promise<void> =>
        new Promise((resolve) => {
            stopped = true;
            // A connection only becomes idle when its request is done, and Node
            // then keeps it open. Close those until none are left.
            const closeIdle = setInterval(() => server.closeIdleConnections(), 20);
            // Also called with an error when the server never listened.
            server.close(() => {
                clearInterval(closeIdle);
                resolve();
            });
            server.closeIdleConnections();
            if (force) server.closeAllConnections();
        });
    // Missing in burger-api before 1.0.0-beta.10: signals then end the process
    // at once, as before.
    const detach = app.attachServer?.({ stop }, options.shutdown);
    if (detach) server.once('close', detach);

    // `fetchHandler()` lazily processes routes on first run. Trigger it
    // first so `createNodeWsBridge()` has what it needs, and so the server
    // doesn't listen before the app is ready.
    void app
        .fetchHandler()
        .then(() => {
            try {
                const bridge = app.createNodeWsBridge({ WebSocketServer });
                server.on('upgrade', (req, socket, head) => {
                    void bridge.handleUpgrade(req, socket, head);
                });
            } catch {
                // No WebSocket routes: createNodeWsBridge() throws. Expected.
            }
        })
        .finally(() => {
            // Stopped while it was still starting.
            if (stopped) return;
            server.listen(options.port ?? 3000, options.hostname);
        });

    return server;
}
