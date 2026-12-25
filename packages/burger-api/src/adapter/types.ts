import type {
    CompiledHandler,
    NativeMethodHandlers,
} from '../router/types.js';
import type {
    FetchHandler,
    RequestHandler,
    TLSOptions,
} from '../types/index.js';

/**
 * Options the runtime passes to an adapter to boot the server.
 *
 * Shared, WinterCG-safe contract: no Bun types. An adapter only translates how
 * a `Request` enters and a `Response` leaves, keeping the core runtime-agnostic.
 * Bun-only options live on `BunAdapterStartOptions` (`adapter/bun/types.ts`).
 */
export interface AdapterStartOptions {
    /**
     * Static routes for the runtime's native dispatch (Bun's `routes` map).
     * Built by the router as method objects; page routes may be plain handlers.
     */
    staticRoutes: Record<
        string,
        CompiledHandler | RequestHandler | NativeMethodHandlers
    >;
    /** The `fetch` fallback for dynamic/wildcard routes (Router.fetch). */
    fetch: FetchHandler;
    /** The port to listen on. */
    port: number;
    /** Optional hostname to bind. */
    hostname?: string;
    /** Debug flag, forwarded for error rendering. */
    debug?: boolean;
    /** Maximum request body size in bytes (runtime default when unset). */
    maxRequestBodySize?: number;
    /** TLS certificate and key; the server speaks HTTPS when set. */
    tls?: TLSOptions;
    /** Idle connection timeout in seconds (Bun, 0 to 255). */
    idleTimeout?: number;
    /** Allow multiple processes to bind the same port (Bun). */
    reusePort?: boolean;
    /** Serve HTTP/2 (Bun). */
    http2?: boolean;
    /** Optional callback invoked once the server is listening. */
    onListen?: () => void;
    /**
     * Optional callback with the raw runtime server handle right after it
     * starts; used to record the server once for lazy `ctx.ip` resolution.
     */
    onServer?: (server: unknown) => void;
}

/**
 * A running server handle. Used only to stop the server (tests / graceful
 * shutdown).
 */
export interface ServerHandle {
    /**
     * Stops the server. `force` closes active connections immediately;
     * otherwise in-flight requests finish and idle keep-alive connections
     * close at once. May return a promise that settles when connections close.
     */
    stop(force?: boolean): void | Promise<void>;
    /** The port the server bound (the real port when asked for port 0). */
    port?: number;
}

/**
 * The runtime adapter seam. A concrete adapter wraps one runtime's server
 * bootstrap (`Bun.serve`, `Deno.serve`, `node:http`, etc.); only this surface
 * touches runtime-specific APIs. Deploy targets that export a `fetch` handler
 * (Workers, Vercel, Deno, Node 24+) use `toFetchHandler()` instead.
 */
export interface RuntimeAdapter {
    start(opts: AdapterStartOptions): ServerHandle;
}
