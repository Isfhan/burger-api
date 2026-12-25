/**
 * Server-Sent Events (SSE) helper for BurgerAPI.
 *
 * `sse(ctx, source, options?)` returns a `text/event-stream` Response with
 * heartbeats, backpressure and cleanup when the client leaves.
 */
import type { BurgerContext } from '../context/context.js';
import { resolveDebug } from '../utils/env.js';
import { isThenable } from '../utils/thenable.js';

/** One Server-Sent Event. Non-string data is JSON encoded. */
export interface SSEEvent<T = unknown> {
    data: T;
    event?: string;
    id?: string;
    retry?: number;
}

/** Options for {@link sse}. */
export interface SSEOptions {
    /**
     * Send a comment line every N seconds so quiet connections stay open.
     * Set `false` to disable. Defaults to 8 seconds: Bun closes a connection
     * after 10 quiet seconds, unless you raise `idleTimeout`.
     */
    heartbeat?: false | number;

    /**
     * Include the real source error message in the `error` event. Defaults
     * to `NODE_ENV === 'development'`, like other error output.
     */
    debug?: boolean;
}

/** What a function source receives. */
export interface SSEStream<T = unknown> {
    /**
     * Sends one event. Await it to go no faster than the client reads. Does
     * nothing after the stream closed.
     */
    send(event: SSEEvent<T>): Promise<void>;

    /** Sends a comment, which clients ignore. */
    comment(text: string): Promise<void>;

    /** Closes the stream after everything sent so far. */
    close(): void;

    /** Aborts when the client leaves or the source fails. */
    readonly signal: AbortSignal;

    /** The last event id sent, or the request's `Last-Event-ID`. */
    readonly lastEventId: string | undefined;
}

type SSEItems<T> = AsyncIterable<T | SSEEvent> | Iterable<T | SSEEvent>;

/**
 * Where the events come from: something to iterate, or a function that gets the
 * stream. The function may return something to iterate (a generator function
 * does), or send events itself; the stream then closes when it finishes.
 */
export type SSESource<T = unknown> =
    | SSEItems<T>
    | ((
          stream: SSEStream<T>
      ) => SSEItems<T> | void | Promise<SSEItems<T> | void>);

const EVENT_MARKER = Symbol.for('burger-api.sse.event');
const GENERIC_ERROR = 'Internal Server Error';

/**
 * Mark an event produced by an async iterable with its `event`, `id` and
 * `retry` fields. Plain items in an iterable are treated as event data.
 */
export function event<T = unknown>(value: SSEEvent<T>): SSEEvent<T> {
    if (value === null || typeof value !== 'object') {
        throw new Error(
            '[burger-api] event() expects an object with a data field, like event({ data: "hello" }).'
        );
    }
    validateEventFields(value);
    const marked: SSEEvent<T> = { ...value };
    Object.defineProperty(marked, EVENT_MARKER, { value: true });
    return marked;
}

function validateEventFields(value: SSEEvent<unknown>): void {
    if (value.event !== undefined) {
        if (typeof value.event !== 'string') {
            throw new Error(
                '[burger-api] SSE event name must be a string. Pass one line, like "message".'
            );
        }
        if (/[\r\n]/.test(value.event)) {
            throw new Error(
                '[burger-api] SSE event name must not contain line breaks. Use one line, like "message".'
            );
        }
    }
    if (value.id !== undefined) {
        if (typeof value.id !== 'string') {
            throw new Error(
                '[burger-api] SSE event id must be a string. Use one line of text.'
            );
        }
        if (/[\r\n]/.test(value.id)) {
            throw new Error(
                '[burger-api] SSE event id must not contain line breaks. Use one line of text.'
            );
        }
        if (value.id.includes('\0')) {
            throw new Error(
                '[burger-api] SSE event id must not contain a NUL character.'
            );
        }
    }
    if (value.retry !== undefined) {
        if (
            typeof value.retry !== 'number' ||
            !Number.isInteger(value.retry) ||
            value.retry < 0
        ) {
            throw new Error(
                '[burger-api] SSE retry must be a non-negative integer in milliseconds, like retry: 3000.'
            );
        }
    }
}

function encodeData(data: unknown): string {
    let text: string;
    if (typeof data === 'string') {
        text = data;
    } else {
        let json: string | undefined;
        try {
            json = JSON.stringify(data);
        } catch (cause) {
            throw new Error(
                '[burger-api] SSE event data must be a string or a JSON-serializable value.',
                { cause }
            );
        }
        text = json ?? '';
    }
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    let out = '';
    for (let i = 0; i < lines.length; i++) {
        out += `data: ${lines[i]}\n`;
    }
    return out;
}

function encodeEvent(value: SSEEvent<unknown>): string {
    validateEventFields(value);
    let out = '';
    if (value.event !== undefined) out += `event: ${value.event}\n`;
    if (value.id !== undefined) out += `id: ${value.id}\n`;
    if (value.retry !== undefined) out += `retry: ${value.retry}\n`;
    out += encodeData(value.data);
    return out + '\n';
}

function encodeComment(text: string): string {
    const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
    let out = '';
    for (let i = 0; i < lines.length; i++) {
        out += `: ${lines[i]}\n`;
    }
    return out + '\n';
}

function encodeErrorEvent(error: unknown, isDebug: boolean): string {
    let message = GENERIC_ERROR;
    if (isDebug) {
        const detail =
            error instanceof Error
                ? error.message || error.name
                : String(error);
        if (detail.length > 0) message = detail;
    }
    return encodeEvent({ event: 'error', data: message });
}

function isMarkedEvent(value: unknown): value is SSEEvent<unknown> {
    return (
        typeof value === 'object' &&
        value !== null &&
        (value as Record<symbol, unknown>)[EVENT_MARKER] === true
    );
}

function contextDebug(ctx: BurgerContext): boolean | undefined {
    const holder = (
        ctx as unknown as { _ipHolder?: { debug?: boolean } }
    )._ipHolder;
    return holder?.debug;
}

function isIterable(value: unknown): value is SSEItems<unknown> {
    if (typeof value !== 'object' || value === null) return false;
    const candidate = value as Record<symbol, unknown>;
    return (
        typeof candidate[Symbol.asyncIterator] === 'function' ||
        typeof candidate[Symbol.iterator] === 'function'
    );
}

/** Encoded events, one per `next()`. */
interface Frames {
    next(): Promise<string | undefined>;
    /** The client left or the source failed: free what the source holds. */
    stop(): void;
}

/** Events pulled from an iterable, one each time the client is ready. */
function iterableFrames(
    items: SSEItems<unknown>,
    onId: (id: string) => void
): Frames {
    const iterator =
        Symbol.asyncIterator in items
            ? items[Symbol.asyncIterator]()
            : items[Symbol.iterator]();
    return {
        async next() {
            const result = await iterator.next();
            if (result.done) return undefined;
            const item: unknown = result.value;
            const value = isMarkedEvent(item) ? item : { data: item };
            const frame = encodeEvent(value);
            if (value.id !== undefined) onId(value.id);
            return frame;
        },
        stop() {
            // Cleanup errors have nobody to go to: the client is gone.
            void (async () => iterator.return?.())().catch(() => {});
        },
    };
}

/** Events pushed by a function source, queued until the client is ready. */
class PushedFrames implements Frames {
    private queue: { frame: string; sent: () => void }[] = [];
    private finished = false;
    private error: { value: unknown } | undefined;
    private wake: (() => void) | undefined;

    push(frame: string): Promise<void> {
        if (this.finished) return Promise.resolve();
        return new Promise((sent) => {
            this.queue.push({ frame, sent });
            this.wake?.();
        });
    }

    finish(error?: { value: unknown }): void {
        if (this.finished) return;
        this.finished = true;
        this.error = error;
        this.wake?.();
    }

    async next(): Promise<string | undefined> {
        while (this.queue.length === 0) {
            if (this.error) throw this.error.value;
            if (this.finished) return undefined;
            await new Promise<void>((resolve) => (this.wake = resolve));
            this.wake = undefined;
        }
        const { frame, sent } = this.queue.shift()!;
        sent();
        return frame;
    }

    stop(): void {
        this.finish();
        // Nobody reads any more: let waiting senders continue.
        for (const { sent } of this.queue) sent();
        this.queue = [];
    }
}

/**
 * Starts a function source. Whether it returns something to iterate may only be
 * known later, so events are read from the queue until then.
 */
function functionFrames(
    source: (stream: SSEStream<never>) => unknown,
    stream: Pick<SSEStream, 'signal' | 'lastEventId'>,
    onId: (id: string) => void
): Frames {
    const pushed = new PushedFrames();
    let returned: Frames | undefined;
    let stopped = false;

    const done = (result: unknown): void => {
        if (isIterable(result)) {
            returned = iterableFrames(result, onId);
            if (stopped) returned.stop();
        }
        pushed.finish();
    };
    const failed = (value: unknown): void => pushed.finish({ value });

    const writer: SSEStream = {
        send(value) {
            const frame = encodeEvent(value);
            if (value.id !== undefined) onId(value.id);
            return pushed.push(frame);
        },
        comment: (text) => pushed.push(encodeComment(text)),
        close: () => pushed.finish(),
        get signal() {
            return stream.signal;
        },
        get lastEventId() {
            return stream.lastEventId;
        },
    };
    try {
        const result = source(writer as SSEStream<never>);
        if (isThenable(result)) result.then(done, failed);
        else done(result);
    } catch (error) {
        failed(error);
    }

    return {
        // Anything sent by hand goes out before the returned items.
        next: async () => (await pushed.next()) ?? returned?.next(),
        stop() {
            stopped = true;
            pushed.stop();
            returned?.stop();
        },
    };
}

/**
 * Returns a `Response` that streams Server-Sent Events.
 *
 * ```ts
 * import { sse } from 'burger-api/sse';
 *
 * export function GET(ctx: BurgerContext) {
 *     return sse(ctx, async function* ({ signal }) {
 *         yield 'hello';
 *     });
 * }
 * ```
 */
export function sse<T = unknown>(
    ctx: BurgerContext,
    source: SSESource<T>,
    options: SSEOptions = {}
): Response {
    if (typeof source !== 'function' && !isIterable(source)) {
        throw new Error(
            '[burger-api] sse() needs something to iterate or a function as its second argument, like sse(ctx, async function* () { yield "hello"; }).'
        );
    }
    const { heartbeat = 8 } = options;
    if (heartbeat !== false && !(heartbeat > 0 && Number.isFinite(heartbeat))) {
        throw new Error(
            '[burger-api] sse() heartbeat must be a number of seconds above 0. Use heartbeat: false to turn it off.'
        );
    }

    const debug = resolveDebug(options.debug ?? contextDebug(ctx));
    const encoder = new TextEncoder();
    const abort = new AbortController();
    const client = ctx.signal;
    let lastEventId = ctx.headers.get('last-event-id') ?? undefined;
    const onId = (id: string): void => {
        lastEventId = id;
    };

    // An iterable may already hold resources, so it is stopped even when the
    // client leaves before reading. A function only starts on the first read.
    let frames =
        typeof source === 'function'
            ? undefined
            : iterableFrames(source, onId);
    let timer: ReturnType<typeof setInterval> | undefined;
    let ended = false;

    /** Ends once. `reason` is set when the source did not finish by itself. */
    const end = (reason?: { value: unknown }): void => {
        if (ended) return;
        ended = true;
        clearInterval(timer);
        client.removeEventListener('abort', onClientAbort);
        if (reason) {
            abort.abort(reason.value);
            frames?.stop();
        }
    };
    let controller: ReadableStreamDefaultController<Uint8Array>;
    const close = (): void => {
        try {
            controller.close();
        } catch {
            // The client already cancelled the stream.
        }
    };
    const onClientAbort = (): void => {
        end({ value: client.reason });
        close();
    };

    const body = new ReadableStream<Uint8Array>(
        {
            start(c) {
                controller = c;
                if (client.aborted) return onClientAbort();
                client.addEventListener('abort', onClientAbort, { once: true });
                if (heartbeat !== false) {
                    timer = setInterval(() => {
                        // Skip it while the client has not read the last one.
                        if (controller.desiredSize === 0) {
                            controller.enqueue(encoder.encode(': heartbeat\n\n'));
                        }
                    }, heartbeat * 1000);
                }
            },
            async pull() {
                try {
                    frames ??= functionFrames(
                        source as (stream: SSEStream<never>) => unknown,
                        {
                            signal: abort.signal,
                            get lastEventId() {
                                return lastEventId;
                            },
                        },
                        onId
                    );
                    const frame = await frames.next();
                    if (ended) return;
                    if (frame !== undefined) {
                        controller.enqueue(encoder.encode(frame));
                        return;
                    }
                    end();
                } catch (error) {
                    if (ended) return;
                    console.error('[burger-api] SSE source error:', error);
                    end({ value: error });
                    controller.enqueue(
                        encoder.encode(encodeErrorEvent(error, debug))
                    );
                }
                close();
            },
            cancel(reason) {
                end({ value: reason });
            },
        },
        // Pull only when the client reads, never ahead.
        { highWaterMark: 0 }
    );

    return new Response(body, {
        headers: {
            'content-type': 'text/event-stream',
            'cache-control': 'no-cache, no-transform',
            'x-accel-buffering': 'no',
        },
    });
}
