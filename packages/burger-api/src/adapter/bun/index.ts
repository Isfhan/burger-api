import { serve } from 'bun';
import { renderUncaught } from '../../errors/http-error.js';
import { isThenable } from '../../utils/thenable.js';
import type {
    RuntimeAdapter,
    ServerHandle,
} from '../types.js';
import type { BunAdapterStartOptions } from './types.js';

/**
 * The primary, optimized runtime adapter. Wraps `Bun.serve` + Bun's native
 * `routes` map for static dispatch, with `Router.fetch` as the fallback for
 * dynamic/wildcard routes (hybrid router).
 *
 * The only place in the framework that touches a Bun-specific server
 * bootstrap. Loaded lazily by `Server` on first `serve()`, so non-Bun bundles
 * never import this module.
 */
export class BunAdapter implements RuntimeAdapter {
    start(opts: BunAdapterStartOptions): ServerHandle {
        const serverOptions: any = {
            hostname: opts.hostname,
            routes: opts.staticRoutes,
            // Sync-first: a sync response skips the async wrapper.
            fetch: (request: Request, server: any) => {
                // Safety net for errors that escape the pipeline.
                // HTTPError subclasses are caught by dispatchOnError.
                // This catches the rest — same renderer as the fetch path.
                try {
                    const result = opts.fetch(request, server);
                    return isThenable(result)
                        ? Promise.resolve(result).catch((error: unknown) =>
                              renderUncaught(error, request, opts.debug)
                          )
                        : result;
                } catch (error) {
                    return renderUncaught(error, request, opts.debug);
                }
            },
            error(error: Error) {
                // Server-level fallback (normal request errors flow through
                // `fetch`): log server-side only; never echo `error.message`
                // to clients.
                console.error(error);
                return new Response('Internal Server Error', {
                    status: 500,
                    headers: { 'Content-Type': 'text/plain' },
                });
            },
            port: opts.port,
        };
        if (opts.maxRequestBodySize !== undefined) {
            serverOptions.maxRequestBodySize = opts.maxRequestBodySize;
        }

        if (opts.tls) {
            serverOptions.tls = opts.tls;
        }
        if (opts.idleTimeout !== undefined) {
            serverOptions.idleTimeout = opts.idleTimeout;
        }
        if (opts.reusePort !== undefined) {
            serverOptions.reusePort = opts.reusePort;
        }
        if (opts.http2 !== undefined) {
            serverOptions.http2 = opts.http2;
        }

        // Add WebSocket handlers if provided
        if (opts.websocket) {
            serverOptions.websocket = opts.websocket;
        }

        let server: ReturnType<typeof serve>;
        try {
            server = serve(serverOptions as Parameters<typeof serve>[0]);
        } catch (error) {
            // A busy port is an operator problem: throw one clear error the
            // caller (app entry, CLI child) can surface; never kill the
            // process from inside the adapter.
            if ((error as { code?: string })?.code === 'EADDRINUSE') {
                throw new Error(
                    `Port ${opts.port} is already in use. Stop the other process or set PORT / --port.`,
                    { cause: error }
                );
            }
            throw error;
        }

        // Hand the raw server to the framework once: the router records it as
        // the lazy `ctx.ip` source (no per-request WeakMap writes).
        opts.onServer?.(server);

        if (opts.onListen) {
            opts.onListen();
        } else {
            console.log(
                `🍔 BurgerAPI is running at: ${opts.tls ? 'https' : 'http'}://${
                    opts.hostname || 'localhost'
                }:${server.port}`
            );
        }

        return {
            stop: (force = false) => server.stop(force),
            port: server.port,
        };
    }
}
