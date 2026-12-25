# Streaming Reference

## Server-Sent Events

Use `sse` from `burger-api/sse` in a route handler. It returns a standard
`Response` with `content-type: text/event-stream`, `cache-control: no-cache,
no-transform` and `x-accel-buffering: no`.

```ts
// src/api/chat/route.ts
import type { BurgerContext } from 'burger-api';
import { event, sse } from 'burger-api/sse';

// Replace with your model call. This fake generator streams text chunks.
async function* fakeModelReply(prompt: string): AsyncGenerator<string> {
    const chunks = ['Sure. ', 'Here ', 'is ', `the answer to "${prompt}".`];
    for (const chunk of chunks) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        yield chunk;
    }
}

export async function POST(ctx: BurgerContext) {
    const { prompt } = await ctx.json<{ prompt: string }>();
    return sse(ctx, fakeModelReply(prompt));
}
```

Each iterable item is one event's data. Strings are sent as text; objects and
other values are JSON encoded. Wrap an item with `event()` to set `event`,
`id` or `retry`:

```ts
yield event({ data: { done: true }, event: 'done', id: 'msg-1' });
```

The source can also be a function that returns the items, now or later. It gets
the stream, so it can stop the model when the client leaves:

```ts
return sse(ctx, ({ signal }) => model.stream(prompt, { signal }));
```

Or a function that sends events itself. The stream closes when the function
finishes, so make it wait for as long as you want to send:

```ts
export async function GET(ctx: BurgerContext) {
    return sse(ctx, async (stream) => {
        await stream.send({ data: 'hello' });
        await stream.comment('working');
        stream.close();
    });
}
```

`SSEStream` provides `send(event)`, `comment(text)`, `close()`, `signal` and
`lastEventId`. `lastEventId` starts from the request's `Last-Event-ID` header
and updates when an event has an `id`.

## Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `heartbeat` | `false \| number` | `8` | Seconds between `: heartbeat` comments, which keep a quiet connection open. Keep it below the server's idle timeout (10 seconds on Bun). `false` turns it off. |
| `debug` | `boolean` | app debug or `NODE_ENV === 'development'` | Include the real source error message in the `error` event. |

## Events and errors

- Multi-line data (LF, CRLF or CR) becomes several `data:` lines.
- Line breaks in `event` or `id`, and NUL in `id`, throw. Never build event
  fields from untrusted input without catching the error.
- A source error is logged and sent as `event: error`, then the stream closes.
  Production sends `Internal Server Error`; debug mode sends the real message.
- When the client leaves, `stream.signal` aborts, the iterator's `return()` is
  called and the heartbeat timer is cleared.
- Backpressure is respected: the iterable is not pulled faster than the client
  reads.
- `ctx.set` headers and cookies apply to the response. The compression hook
  skips event streams. Timeout hooks measure until the response starts, so they
  do not cut off a running stream.
