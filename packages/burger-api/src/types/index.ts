import type {
    BurgerContext,
    BurgerEnv,
    BurgerExecutionContext,
} from '../context/context.js';
import type { SchemaInput, ValidatorConfig } from '../validation/types.js';
import type { RouteHooks, TransformMap } from '../lifecycle/types.js';
export type { RouteHooks, GlobalHooks, TransformMap } from '../lifecycle/types.js';
import type { OpenAPIConfig } from './openapi-config.js';
import type { RuntimeAdapter } from '../adapter/types.js';
import type { WebSocketRouteDefinition } from '../ws/types.js';
import type { HTTPMethod, LowercaseHTTPMethod } from '../utils/routing.js';
import type { RuntimeTarget } from '../runtime/capabilities.js';

/**
 * Minimal structural view of the running server exposed to `fetch` handlers.
 * The web-standard surface: upgrade a WebSocket upgrade request (Bun) or stop
 * the server. Never references Bun types.
 */
export interface ServerInfo {
    upgrade(request: Request, options?: Record<string, unknown>): boolean;
    stop(): void;
}

/**
 * Framework-level server options. Deliberately Web-Standard: no Bun types.
 * Bun-specific tuning lives on the adapter (`BunAdapterStartOptions`).
 */
export interface ServerOptions {
    /**
     * The title of the API. This is an optional property that can be used
     * to specify a custom title for the API documentation.
     */
    title?: string;

    /**
     * The description of the API. This is an optional property that can be used
     * to provide a brief overview of the API.
     */
    description?: string;

    /**
     * The directory path to load API routes from.
     * If not specified, `src/api` is auto-resolved when it exists.
     */
    apiDir?: string;

    /**
     * The prefix for the API routes.
     * If not specified, the default prefix is 'api'.
     */
    apiPrefix?: string;

    /**
     * The directory path to load page routes from.
     * If not specified, `src/pages` is auto-resolved when it exists.
     */
    pageDir?: string;

    /**
     * The prefix for the page routes.
     * If not specified, pages mount at the root (no prefix).
     */
    pagePrefix?: string;

    /**
     * The directory path to load WebSocket routes from.
     * If not specified, no WebSocket routes are loaded.
     */
    wsDir?: string;

    /**
     * The version of the API. This is an optional property that can be used
     * to specify the version of the API.
     */
    version?: string;

    /**
     * Enables or disables debug mode. This is an optional property
     * that, when set to true, can be used to output additional debugging
     * information to the console or logs to aid in development and troubleshooting.
     */
    debug?: boolean;

    /**
     * Pre-built API routes (e.g. from CLI build). When provided, apiDir is ignored
     * and no runtime filesystem scanning is performed. Used for bundled/executable builds.
     */
    apiRoutes?: RouteDefinition[];

    /**
     * Pre-built page routes (e.g. from CLI build). When provided, pageDir is ignored
     * and no runtime filesystem scanning is performed. Used for bundled/executable builds.
     */
    pageRoutes?: PageDefinition[];

    /**
     * Pre-built static asset routes from the CLI build (files under
     * `<pageDir>/assets/` embedded as base64). When present, assets are
     * served from the embedded table; otherwise dev reads them from disk
     * under `pageDir`.
     */
    assetRoutes?: import('../core/assets.js').EmbeddedAsset[];

    /**
     * Pre-built WebSocket routes (e.g. from CLI build). When provided, wsDir is
     * ignored and no runtime filesystem scanning is performed. Wired through
     * both `serve()` (Bun) and `fetchHandler()`/`toFetchHandler()` (the
     * WinterCG entry) — see `ws/platform.ts` for per-runtime upgrade support.
     * Used for bundled/executable builds.
     */
    wsRoutes?: WebSocketRouteDefinition[];

    /**
     * Validation configuration: coercion, response-validation mode, and error
     * rendering.
     */
    validation?: ValidatorConfig;

    /**
     * JIT-compile each route's HookPlan into a single async function.
     * ON by default; capability-probed at startup, so runtimes that forbid
     * dynamic code generation (Cloudflare Workers) silently keep the
     * interpreter. Set `false` to opt out.
     */
    jit?: boolean;

    /**
     * Dynamic-route dispatch engine for the fetch-fallback path.
     * `'auto'` (default) and `'trie'` use the radix trie; `'regex'` opts into
     * a compiled regex alternation matcher. Static dispatch is unaffected.
     */
    engine?: 'auto' | 'regex' | 'trie';

    /**
     * OpenAPI configuration for production builds. When using pre-built
     * `apiRoutes`, the convention file cannot be discovered from the filesystem,
     * so the config must be passed here. In dev mode, `openapi.config.ts` is
     * auto-discovered and this field is ignored.
     */
    openapi?: OpenAPIConfig;

    /**
     * Pre-resolved global hooks module (e.g. from `src/hooks.ts`).
     * Only used in production builds (when `apiRoutes` is provided).
     * In dev mode, `src/hooks.ts` is auto-discovered and this field is ignored.
     */
    globalHooks?: Record<string, unknown>;

    /**
     * Pre-resolved plugins module (e.g. from `src/plugins.ts`).
     * Only used in production builds (when `apiRoutes` is provided).
     * In dev mode, `src/plugins.ts` is auto-discovered and this field is ignored.
     */
    pluginsModule?: Record<string, unknown>;

    /**
     * Pre-resolved providers module (e.g. from `src/providers.ts`).
     * Only used in production builds (when `apiRoutes` is provided).
     * In dev mode, `src/providers.ts` is auto-discovered and this field is ignored.
     */
    providersModule?: Record<string, unknown>;

    /**
     * Optional hostname to bind for `serve()`. Web-standard; forwarded to the
     * adapter.
     */
    hostname?: string;

    /**
     * Maximum request body size in bytes for `serve()` (Bun's default is
     * 128 MB). Larger bodies are rejected by the runtime with 413.
     */
    maxRequestBodySize?: number;

    /**
     * Serve HTTPS (and WSS) from `serve()` on Bun. Pass the certificate and
     * private key as PEM strings or files (`Bun.file('cert.pem')`).
     * Ignored by `fetchHandler()`: on other platforms the host handles HTTPS.
     */
    tls?: TLSOptions;

    /**
     * Graceful shutdown for `serve()` (and `@burger-api/node-server`).
     * `false` disables it and installs no signal handlers. Seconds.
     * Defaults: timeout 10, delay 0.
     */
    shutdown?: false | ShutdownOptions;

    /**
     * Idle connection timeout in seconds for `serve()` on Bun (0 to 255).
     * `0` disables the timeout. Ignored by `fetchHandler()`.
     */
    idleTimeout?: number;

    /**
     * Allow several processes to bind the same port on Bun (`SO_REUSEPORT`,
     * Linux). Ignored by `fetchHandler()`.
     */
    reusePort?: boolean;

    /**
     * Serve HTTP/2 on Bun. Ignored by `fetchHandler()`.
     */
    http2?: boolean;

    /**
     * Optional runtime adapter override (test/embed seam). Defaults to the Bun
     * adapter, loaded lazily on first `serve()` so non-Bun bundles never
     * import it.
     */
    adapter?: RuntimeAdapter;

    /**
     * The deployment target this build was produced for — set automatically
     * by `burger-api build --target=<platform>`. When present, WebSocket
     * upgrade handling trusts this over live runtime detection: some targets
     * (Node, Vercel) are structurally indistinguishable via `globalThis`
     * alone, so a declared target resolves the ambiguity that live
     * detection cannot. See `runtime/capabilities.ts`.
     */
    runtimeTarget?: RuntimeTarget;
}

/** A PEM value: text, a file (`Bun.file(...)`), or raw bytes. */
export type TLSValue = string | Blob | ArrayBuffer | ArrayBufferView;

/** TLS settings for `serve()`, passed to `Bun.serve` as `tls`. */
export interface TLSOptions {
    /** Certificate chain (PEM). */
    cert: TLSValue | TLSValue[];
    /** Private key (PEM). */
    key: TLSValue | TLSValue[];
    /** Passphrase for an encrypted private key. */
    passphrase?: string;
    /** Extra CA certificates (PEM). */
    ca?: TLSValue | TLSValue[];
    /** Host name this certificate is for (SNI). */
    serverName?: string;
}

/** Graceful shutdown timing, in seconds. */
export interface ShutdownOptions {
    /** Seconds to wait for running requests before forcing close. Default 10. */
    timeout?: number;
    /** Seconds to wait after the signal before stopping the listener. Default 0. */
    delay?: number;
}

/** Options for `burger.provide()`, including optional cleanup. */
export interface ProvideOptions<T = unknown> {
    /** Called once when the app stops, in reverse registration order. */
    onStop?: (service: T) => void | Promise<void>;
}

/**
 * A request handler function that processes incoming HTTP requests.
 * @param ctx - The BurgerContext object containing request data and services.
 * @returns A Response object or a Promise that resolves to a Response object.
 */
export type RequestHandler = (
    ctx: BurgerContext
) => Promise<Response> | Response;

/**
 * A fetch handler function that can be used to handle a request.
 * This can be a function that returns a Promise of a Response,
 * or a function that returns a Response.
 *
 * `server` is an optional structural view of the running server (upgrade/stop)
 * — Web-Standard, never Bun-specific.
 */
export type FetchHandler = (
    request: Request,
    server?: ServerInfo,
    env?: BurgerEnv,
    executionCtx?: BurgerExecutionContext
) => Promise<Response> | Response;

/**
 * The handler returned by `burger.fetchHandler()` and wrapped by
 * `toFetchHandler(burger)`: a Web-Standard dispatch entry that accepts the
 * platform bindings (`env`, `executionCtx`) supplied by WinterCG runtimes
 * (Cloudflare Workers, Vercel, Deno, Node 24+). On Bun both are `undefined`.
 */
export type EnvFetchHandler = (
    request: Request,
    env?: BurgerEnv,
    executionCtx?: BurgerExecutionContext
) => Promise<Response>;

export interface RouteDefinition {
    /**
     * The path of the route.
     */
    path: string;
    /**
     * An object containing the request handlers for each HTTP method.
     * The keys are the HTTP method names (e.g. "GET", "POST", etc.);
     * only the methods in the {@link HTTPMethod} union are accepted —
     * anything else fails at compile time and would 405 at runtime.
     * The values are the request handlers for that method.
     */
    handlers: Partial<Record<HTTPMethod, RequestHandler>>;
    /**
     * Lifecycle hooks declared in `hooks.ts`. Carried raw from the
     * compiler and compiled into a frozen `HookPlan` by RouterCompiler. Mapped
     * onto the single pipeline: `beforeRoute` (global → route) runs before
     * the handler; `afterRoute` / `mapResponse` are response hooks.
     * `route.ts` contains handlers only — there is no
     * per-route `hooks` export.
     */
    hooks?: RouteHooks;

    /**
     * An optional route schema to validate the request data against.
     * This property is set by the user when defining a route.
     * The schema is used to validate the request data for each HTTP method.
     * The keys are the HTTP method names (in lowercase) and the values are
     * the Zod schema objects for that method.
     */
    schema?: RouteSchema;

    /**
     * Optional OpenAPI metadata to generate documentation for the route.
     * If provided, this property should define an object where each key
     * is an HTTP method name (in lowercase), and the value is an object
     * containing the OpenAPI metadata for that method.
     */
    openapi?: openapi;

    /**
     * Indicates if this route is a wildcard route.
     * True for routes using the `[...]` syntax.
     * This property is used internally to identify wildcard routes.
     */
    isWildcard?: boolean;

    /**
     * Route-specific configuration from `config.ts`. Available as `ctx.config`
     * at runtime. Core reads only `responseValidation` ('off' | 'dev' |
     * 'enforce' — overrides `ServerOptions.validation.responseValidation`
     * for this route). Every other key (auth, cache, timeout, …) is plain
     * data that core never acts on — hooks and plugins (e.g. an auth plugin
     * reading `ctx.config.auth`) give it meaning.
     *
     * Uppercase method keys (`{ POST: { auth: { required: true } } }`) are
     * per-method overrides, shallow-merged over the route-wide options for
     * that method only.
     */
    config?: Record<string, unknown>;
}

/**
 * The per-method body of a route schema. For each HTTP method you can
 * optionally define:
 * - params: for URL parameters,
 * - query: for query string parameters,
 * - headers / cookies / body: for the corresponding request data,
 * - form: for a `multipart/form-data` or urlencoded form body,
 * - response: per-status response schemas validated after the handler.
 */
export interface MethodSchema {
    params?: SchemaInput;
    query?: SchemaInput;
    headers?: SchemaInput;
    cookies?: SchemaInput;
    body?: SchemaInput;
    /**
     * A form body (`multipart/form-data` or
     * `application/x-www-form-urlencoded`). Files arrive as `File`; a
     * repeated field becomes an array. A method has `body` or `form`,
     * not both.
     */
    form?: SchemaInput;
    /** Per-route opt-in override for coercion. */
    coerce?: boolean;
    /** Per-status-code response schemas, validated after the handler. */
    response?: Record<string, SchemaInput>;
}

/**
 * Define a type for the route schema.
 *
 * Keys are HTTP method names; both lowercase (canonical, matching the
 * compiled form) and uppercase (accepted by the compiler for programmatic
 * routes) are legal at runtime, so both are accepted here. Anything else
 * fails at compile time.
 */
export type RouteSchema = Partial<
    Record<LowercaseHTTPMethod | HTTPMethod, MethodSchema>
> & {
    /**
     * `export const coerce = true` in `schema.ts`: default coercion for
     * every method in the file. A per-method `coerce` overrides nothing —
     * either flag enables coercion for that method.
     */
    coerce?: boolean;
};

/**
 * Per-method OpenAPI metadata. Each key is an HTTP method name in lowercase
 * (the compiled form the OpenAPI generator reads); uppercase keys are a
 * silent no-op at runtime, so they are rejected at compile time.
 */
export interface OpenAPIMeta {
    summary?: string;
    description?: string;
    tags?: string[];
    operationId?: string;
    deprecated?: boolean;
    responses?: Record<string, Record<string, unknown>>;
    externalDocs?: {
        description?: string;
        url?: string;
    };
}

/**
 * Optional OpenAPI metadata to enrich the route's documentation.
 * Keyed by lowercase HTTP method; see {@link OpenAPIMeta}.
 *
 * Routes without `openapi` metadata ARE included in the generated document:
 * the operation is derived from the route path, handlers and schema.
 */
export type openapi = Partial<Record<LowercaseHTTPMethod, OpenAPIMeta>>;

/**
 * The shape of a `burger.build.ts` export — build-time settings read by the
 * CLI (dirs, prefixes, debug). The dir/prefix fields are always present in
 * a scaffolded file (convention defaults apply otherwise). Build-time only;
 * runtime options belong in `new Burger({...})` (`ServerOptions`).
 */
export interface BuildConfig {
    /** Directory with API route files (e.g. `./src/api`). */
    apiDir: string;
    /** Directory with HTML page files (e.g. `./src/pages`). */
    pageDir: string;
    /** URL prefix for API routes (default `/api`). */
    apiPrefix: string;
    /** URL prefix for page routes (default `/`). */
    pagePrefix: string;
    /** Directory with WebSocket route files (e.g. `./src/websocket`). */
    wsDir?: string;
    /** Extra logging when true. */
    debug?: boolean;
    /**
     * Deployment target for `burger-api build --target=<platform>`.
     * Defaults to `'bun'`. See `RUNTIME_CAPABILITIES` for what each target
     * supports.
     */
    target?: RuntimeTarget;
}

/**
 * Empty interface for module augmentation. Extend this to type the route's
 * `config.ts` options, so `ctx.config` is typed for hooks and plugins:
 *
 * ```ts
 * declare module "burger-api" {
 *     interface RouteConfig {
 *         auth: boolean;
 *         timeout: number;
 *     }
 * }
 * ```
 *
 * Without augmentation, unknown keys read as `unknown`; augment to type
 * them.
 *
 * Core itself only reads `responseValidation`; keys such as `auth`,
 * `cache` or `timeout` do nothing unless a plugin or hook reads them.
 */
export interface RouteConfig {
    /**
     * Response-validation mode for this route, overriding
     * `ServerOptions.validation.responseValidation`:
     * `'off'` (skip), `'dev'` (warn only), `'enforce'` (replace with an
     * error response).
     */
    responseValidation?: 'off' | 'dev' | 'enforce';
    /**
     * Any other option (`auth`, `cache`, `timeout`, …) is plain data core
     * never acts on. The index signature keeps `satisfies RouteConfig`
     * compiling for them; augment `RouteConfig` to type them.
     */
    [key: string]: unknown;
}

export interface PageDefinition {
    path: string;
    handler: RequestHandler;
    /** Origin of the page (file path) — used in collision errors. */
    source?: string;
}

export interface TrieNode {
    children: Map<string, TrieNode>; // Static path segments, like "users"
    paramChild?: TrieNode; // Dynamic segments, like ":id"
    paramName?: string; // Name of dynamic parameter, like "id"
    wildcardChild?: TrieNode; // Wildcard segments, like "*"
    isWildcard?: boolean; // True for wildcard routes [...]
    route?: RouteDefinition; // Route definition at leaf node
}

// Re-export the public-facing context types so consumers can reference
// them from the package root (e.g. `RouteMeta`, `ContextSet`).
export type {
    ContextField,
    ContextInit,
    ContextSet,
    RouteAccessInfo,
    RouteMeta,
} from '../context/types.js';

// Re-export OpenAPI config types
export type {
    OpenAPIConfig,
    DocsProvider,
    DocsProviderOptions,
    OpenAPIObject,
    JsonSchemaConverter,
    DocsAuth,
    OpenAPIServer,
    OpenAPIContact,
    OpenAPILicense,
    OpenAPIExternalDocs,
} from './openapi-config.js';
