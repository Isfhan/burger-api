import type { ServerOptions } from '../types/index.js';
import type {
    AdapterStartOptions,
    RuntimeAdapter,
    ServerHandle,
} from '../adapter/types.js';
import type { BunAdapterStartOptions } from '../adapter/bun/types.js';

/**
 * Non-foldable module id for the Bun adapter: bundlers keep dynamic imports
 * with non-static specifiers external, so `bun` never enters WinterCG bundles.
 */
function adapterModuleId(): string {
    return ['burger-api', 'adapter', 'bun'].join('/');
}

/**
 * Thin server wrapper. Owns the runtime adapter and delegates bootstrap to it.
 * The Bun adapter loads lazily on first `start()`, so WinterCG bundles — which
 * only use `toFetchHandler()` — never contain a `bun` import.
 */
export class Server {
    private options: ServerOptions;
    private adapter?: RuntimeAdapter;
    private handle?: ServerHandle;
    private onStop?: () => void;

    constructor(
        options: ServerOptions,
        adapter?: RuntimeAdapter,
        onStop?: () => void
    ) {
        this.options = options;
        this.adapter = adapter;
        this.onStop = onStop;
    }

    /**
     * Starts the server via the configured adapter, loading the Bun adapter
     * lazily on first use.
     * @param opts adapter bootstrap options (static routes, fetch fallback, port).
     * @returns the port the server bound.
     */
    public async start(
        opts: AdapterStartOptions | BunAdapterStartOptions
    ): Promise<number> {
        if (!this.adapter) {
            const { BunAdapter } = (await import(adapterModuleId())) as typeof import('../adapter/bun/index.js');
            this.adapter = new BunAdapter();
        }
        this.handle = this.adapter.start({
            ...opts,
            hostname: opts.hostname ?? this.options.hostname,
            debug: opts.debug ?? this.options.debug,
            maxRequestBodySize:
                opts.maxRequestBodySize ?? this.options.maxRequestBodySize,
            tls: opts.tls ?? this.options.tls,
            idleTimeout: opts.idleTimeout ?? this.options.idleTimeout,
            reusePort: opts.reusePort ?? this.options.reusePort,
            http2: opts.http2 ?? this.options.http2,
        });
        return this.handle.port ?? opts.port;
    }

    /** Takes over a server started elsewhere (see `Burger.attachServer`). */
    public attach(handle: ServerHandle): void {
        this.handle = handle;
    }

    /**
     * Stops the running server (no-op if it was never started).
     */
    public stop(): void {
        if (this.handle) {
            const handle = this.handle;
            this.handle = undefined;
            void handle.stop();
            console.log('Server stopped.');
            this.onStop?.();
        }
    }

    /**
     * Stops the running server and waits until its connections close.
     * `force` terminates active connections immediately. Keeps the handle
     * until the stop settles so a later force stop can still reach the same
     * runtime server.
     */
    public async stopAndWait(force = false): Promise<void> {
        const handle = this.handle;
        if (!handle) return;
        try {
            await handle.stop(force);
        } finally {
            if (this.handle === handle) {
                this.handle = undefined;
                this.onStop?.();
            }
        }
    }

    /**
     * Returns true once the adapter has started a server.
     */
    public isRunning(): boolean {
        return this.handle !== undefined;
    }
}
