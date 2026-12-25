/**
 * Types of the BurgerAPI client. They read the route schemas through the
 * Standard Schema contract, so a frontend needs no schema library.
 *
 * Types only, no runtime logic.
 */

/**
 * One route in the generated `client.gen.ts`: its methods, and the type of
 * its `schema.ts` when it has one.
 */
export type ApiRoute<TMethods extends string, TSchema = {}> = {
    [M in TMethods]: M extends keyof TSchema ? TSchema[M] : {};
};

/** Methods the client can send. */
export type ClientMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

type Values<T> = T[keyof T];

type StandardTypes<TSchema> = TSchema extends {
    '~standard': { types?: infer T };
}
    ? NonNullable<T>
    : unknown;

/** What a schema accepts. */
type InputOf<TSchema> =
    StandardTypes<TSchema> extends { input: infer I } ? I : unknown;

/** What a schema returns. */
type OutputOf<TSchema> =
    StandardTypes<TSchema> extends { output: infer O } ? O : unknown;

/**
 * The input of an object schema. A coercing field (`z.coerce.number()`)
 * accepts `unknown`, so its output type or a string is used instead.
 */
type FieldsOf<TSchema> = Fields<InputOf<TSchema>, OutputOf<TSchema>>;
type Fields<I, O> = I extends readonly unknown[]
    ? I
    : I extends object
      ? {
            [K in keyof I]: unknown extends I[K]
                ? K extends keyof O
                    ? O[K] | string
                    : unknown
                : I[K];
        }
      : I;

// --- Request ---------------------------------------------------------------

type ParamNames<TPath extends string> =
    TPath extends `${infer Head}/${infer Tail}`
        ? ParamNames<Head> | ParamNames<Tail>
        : TPath extends `:${infer Name}`
          ? Name
          : never;

/** A key that may be left out when nothing inside it is required. */
type Slot<K extends string, T> = {} extends T
    ? { [P in K]?: T }
    : { [P in K]: T };

type ParamsSlot<TPath extends string, TRoute> = [ParamNames<TPath>] extends [
    never,
]
    ? { params?: never }
    : TRoute extends { params: infer S }
      ? { params: FieldsOf<S> }
      : { params: { [K in ParamNames<TPath>]: string | number } };

type WildcardSlot<TPath extends string> = TPath extends
    | `${string}/*`
    | `${string}/*/${string}`
    ? {
          /** The path parts matched by `[...]`, one item per part. */
          wildcardParams: readonly (string | number)[];
      }
    : { wildcardParams?: never };

type QuerySlot<TRoute> = TRoute extends { query: infer S }
    ? Slot<'query', FieldsOf<S>>
    : { query?: Record<string, unknown> };

type HeadersSlot<TRoute> = {
    /** Headers for this request. They replace client headers of the same name. */
    headers?: TRoute extends { headers: infer S }
        ? Partial<FieldsOf<S>> & Record<string, unknown>
        : Record<string, unknown>;
};

type BodySlot<TMethod, TRoute> = TRoute extends { body: infer S }
    ? { body: FieldsOf<S>; form?: never }
    : TRoute extends { form: infer S }
      ? { form: FieldsOf<S>; body?: never }
      : TMethod extends 'GET'
        ? { body?: never; form?: never }
        : { body?: unknown; form?: Record<string, unknown> };

/** Everything one request can carry. */
export type RequestOptions<
    TMethod,
    TPath extends string,
    TRoute,
> = ParamsSlot<TPath, TRoute> &
    WildcardSlot<TPath> &
    QuerySlot<TRoute> &
    HeadersSlot<TRoute> &
    BodySlot<TMethod, TRoute> & {
        /** Cancels the request. */
        signal?: AbortSignal;
        /** Other `fetch` options, like `credentials` or `cache`. */
        init?: Omit<RequestInit, 'method' | 'body' | 'headers' | 'signal'>;
    };

// --- Response --------------------------------------------------------------

type Status2xx = 200 | 201 | 202 | 203 | 204 | 205 | 206 | 207 | 208 | 226;
type Status3xx = 300 | 301 | 302 | 303 | 304 | 307 | 308;
type Status4xx =
    | 400 | 401 | 402 | 403 | 404 | 405 | 406 | 407 | 408 | 409 | 410 | 411
    | 412 | 413 | 414 | 415 | 416 | 417 | 418 | 421 | 422 | 423 | 424 | 425
    | 426 | 428 | 429 | 431 | 451;
type Status5xx = 500 | 501 | 502 | 503 | 504 | 505 | 506 | 507 | 508 | 510 | 511;
type StatusError = Status3xx | Status4xx | Status5xx;

interface StatusClasses {
    '2xx': Status2xx;
    '3xx': Status3xx;
    '4xx': Status4xx;
    '5xx': Status5xx;
}

/** The error body BurgerAPI sends by default (RFC 9457 Problem Details). */
export interface ProblemDetails {
    type?: string;
    title?: string;
    status?: number;
    detail?: string;
    /** Validation issues, grouped by where they were found. */
    errors?: Record<string, { path: (string | number)[]; message: string }[]>;
    [key: string]: unknown;
}

/** A 2xx response. */
export interface ApiSuccess<TStatus, TData> {
    ok: true;
    status: TStatus;
    data: TData;
    error?: undefined;
    response: Response;
}

/** Any other response. */
export interface ApiFailure<TStatus, TError> {
    ok: false;
    status: TStatus;
    data?: undefined;
    error: TError;
    response: Response;
}

type KeyStatus<K> = K extends number
    ? K
    : K extends `${infer N extends number}`
      ? N
      : never;

/** Statuses a route declares one by one, like `200`. */
type ExactStatuses<TMap> = KeyStatus<keyof TMap>;

/** The statuses one key stands for. An exact status wins over its class. */
type StatusesOf<TMap, K> = K extends keyof StatusClasses
    ? Exclude<StatusClasses[K], ExactStatuses<TMap>>
    : KeyStatus<K>;

type DeclaredStatuses<TMap> = Values<{
    [K in keyof TMap]: StatusesOf<TMap, K>;
}>;

type Successes<TMap> = Values<{
    [K in keyof TMap]: [StatusesOf<TMap, K> & Status2xx] extends [never]
        ? never
        : ApiSuccess<StatusesOf<TMap, K>, InputOf<TMap[K]>>;
}>;

type Failures<TMap> = Values<{
    [K in keyof TMap]: [StatusesOf<TMap, K> & StatusError] extends [never]
        ? never
        : ApiFailure<StatusesOf<TMap, K>, InputOf<TMap[K]>>;
}>;

type ResultOf<TMap> =
    | ([Successes<TMap>] extends [never]
          ? ApiSuccess<Status2xx, unknown>
          : Successes<TMap>)
    | Failures<TMap>
    | ApiFailure<Exclude<StatusError, DeclaredStatuses<TMap>>, ProblemDetails>;

/**
 * What a request resolves to. Check `ok` (or `status`) to know if you have
 * `data` or `error`.
 */
export type ApiResult<TRoute> = TRoute extends { response: infer TMap }
    ? ResultOf<TMap>
    : ResultOf<{}>;

// --- Client ----------------------------------------------------------------

/** The paths of an API that have a method. */
export type PathsOf<TApi, TMethod extends string> = {
    [P in keyof TApi]: TMethod extends keyof TApi[P] ? P : never;
}[keyof TApi] &
    string;

type RouteOf<TApi, TPath, TMethod> = TPath extends keyof TApi
    ? TMethod extends keyof TApi[TPath]
        ? TApi[TPath][TMethod]
        : never
    : never;

/** Options are required only when the route needs something. */
type OptionsArgs<T> = {} extends T ? [options?: T] : [options: T];

/**
 * The arguments of each path. The `string` entry is what TypeScript sees while
 * it still works out the path of a call: without it, it would go through the
 * options of every route for each call, which takes seconds in a large API.
 */
type ArgsByPath<TApi, TMethod extends ClientMethod> = {
    [P in PathsOf<TApi, TMethod>]: OptionsArgs<
        RequestOptions<TMethod, P, RouteOf<TApi, P, TMethod>>
    >;
} & { [path: string]: [options?: {}] };

type Send<TApi, TMethod extends ClientMethod> = <TPath extends string>(
    path: TPath extends PathsOf<TApi, TMethod> ? TPath : PathsOf<TApi, TMethod>,
    ...args: ArgsByPath<TApi, TMethod>[TPath]
) => Promise<ApiResult<RouteOf<TApi, TPath, TMethod>>>;

/** The client returned by `createClient`. */
export interface ApiClient<TApi> {
    get: Send<TApi, 'GET'>;
    post: Send<TApi, 'POST'>;
    put: Send<TApi, 'PUT'>;
    patch: Send<TApi, 'PATCH'>;
    delete: Send<TApi, 'DELETE'>;
}

/** The success data of a route, for props and variables. */
export type ApiData<
    TApi,
    TMethod extends ClientMethod,
    TPath extends PathsOf<TApi, TMethod>,
> = Extract<ApiResult<RouteOf<TApi, TPath, TMethod>>, { ok: true }>['data'];

/** The JSON body a route accepts, for forms and variables. */
export type ApiBody<
    TApi,
    TMethod extends ClientMethod,
    TPath extends PathsOf<TApi, TMethod>,
> = RouteOf<TApi, TPath, TMethod> extends { body: infer S }
    ? FieldsOf<S>
    : never;
