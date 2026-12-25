/** `createClient` against real apps: in process, and over HTTP on Bun. */
import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { z } from 'zod';
import { Burger } from '../../src/index';
import { createClient } from '../../src/client/index';
import type { ApiRoute, ClientOptions } from '../../src/client/index';
import { createTestApp } from '../../src/testing/index';
import { sse } from '../../src/sse/index';
import { freePort } from '../free-port';
import type { BurgerContext } from '../../src/context/context';

const itemSchema = {
    GET: {
        params: z.object({ id: z.string() }),
        query: z.object({
            page: z.coerce.number().optional(),
            tags: z.array(z.string()).optional(),
            since: z.coerce.date().optional(),
        }),
    },
    POST: {
        body: z.object({ name: z.string().min(2) }),
        response: { 201: z.object({ name: z.string() }) },
    },
};
const uploadSchema = {
    POST: {
        form: z.object({
            title: z.string(),
            tags: z.array(z.string()),
            file: z.instanceof(File),
        }),
    },
};

interface Api {
    '/api/items/:id': ApiRoute<'GET' | 'POST', typeof itemSchema>;
    '/api/upload': ApiRoute<'POST', typeof uploadSchema>;
    '/api/files/*': ApiRoute<'GET'>;
    '/api/echo': ApiRoute<'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'>;
    '/api/kind/:kind': ApiRoute<'GET'>;
    '/api/missing': ApiRoute<'GET'>;
}

const echo = async (ctx: BurgerContext) =>
    Response.json({
        method: ctx.request.method,
        headers: ctx.request.headers.toJSON(),
        text: await ctx.request.text(),
    });

const kinds: Record<string, () => Response> = {
    text: () => new Response('hello'),
    empty: () => new Response(null, { status: 204 }),
    html: () =>
        new Response('<h1>Bad gateway</h1>', {
            status: 502,
            headers: { 'content-type': 'text/html' },
        }),
    broken: () =>
        new Response('{oops', { headers: { 'content-type': 'application/json' } }),
    file: () =>
        new Response(new Uint8Array([1, 2, 3]), {
            headers: { 'content-type': 'application/octet-stream' },
        }),
};

const createApp = () =>
    new Burger({
        apiRoutes: [
            {
                path: '/api/items/:id',
                handlers: {
                    GET: (ctx) =>
                        Response.json({
                            params: ctx.validated!.params,
                            query: ctx.validated!.query,
                        }),
                    POST: (ctx) =>
                        Response.json(ctx.validated!.body, { status: 201 }),
                },
                schema: {
                    get: itemSchema.GET,
                    post: itemSchema.POST,
                },
            },
            {
                path: '/api/upload',
                handlers: {
                    POST: async (ctx) => {
                        const form = ctx.validated!.form as {
                            title: string;
                            tags: string[];
                            file: File;
                        };
                        return Response.json({
                            title: form.title,
                            tags: form.tags,
                            file: await form.file.text(),
                        });
                    },
                },
                schema: { post: uploadSchema.POST },
            },
            {
                path: '/api/files/*',
                handlers: { GET: (ctx) => Response.json(ctx.wildcardParams) },
            },
            {
                path: '/api/echo',
                handlers: {
                    GET: echo,
                    POST: echo,
                    PUT: echo,
                    PATCH: echo,
                    DELETE: echo,
                },
            },
            {
                path: '/api/kind/:kind',
                handlers: {
                    GET: (ctx) =>
                        ctx.params.kind === 'sse'
                            ? sse(ctx, ({ send }) => send({ data: 'hi' }))
                            : kinds[ctx.params.kind!]!(),
                },
            },
        ],
    });

/** What the echo route answers. */
type Echo = { method: string; headers: Record<string, string>; text: string };

const run = (name: string, connect: (options?: ClientOptions) => ReturnType<typeof createClient<Api>>) =>
    describe(name, () => {
        it('sends params and query', async () => {
            const { data, status } = await connect().get('/api/items/:id', {
                params: { id: 'a/b ü?#%' },
                query: {
                    page: 2,
                    tags: ['x&y', 'z'],
                    since: new Date('2026-01-02T03:04:05.000Z'),
                },
            });
            expect(status).toBe(200);
            expect(data).toEqual({
                params: { id: 'a/b ü?#%' },
                query: {
                    page: 2,
                    tags: ['x&y', 'z'],
                    since: '2026-01-02T03:04:05.000Z',
                },
            });
        });

        it('sends a JSON body and returns the created data', async () => {
            const result = await connect().post('/api/items/:id', {
                params: { id: '1' },
                body: { name: 'Ada' },
            });
            expect(result.ok).toBe(true);
            expect(result.status).toBe(201);
            expect(result.data).toEqual({ name: 'Ada' });
        });

        it('returns a validation failure as error, without throwing', async () => {
            const result = await connect().post('/api/items/:id', {
                params: { id: '1' },
                body: { name: 'A' },
            });
            expect(result.ok).toBe(false);
            expect(result.status).toBe(422);
            expect(result.data).toBeUndefined();
            if (!result.ok) {
                expect(result.error.title).toBe('Validation Error');
                expect(result.error.errors?.body?.[0]?.path).toEqual(['name']);
            }
        });

        it('returns 404 as error', async () => {
            const result = await connect().get('/api/missing');
            expect(result.status).toBe(404);
            expect(result.error?.title).toBe('Not Found');
        });

        it('sends a form with a file and repeated fields', async () => {
            const { data } = await connect().post('/api/upload', {
                form: {
                    title: 'Doc',
                    tags: ['a', 'b'],
                    file: new File(['content'], 'a.txt'),
                },
            });
            expect(data).toEqual({
                title: 'Doc',
                tags: ['a', 'b'],
                file: 'content',
            });
        });

        it('sends wildcard parts, each one encoded', async () => {
            const { data } = await connect().get('/api/files/*', {
                wildcardParams: ['docs', 'a b/c.png'],
            });
            expect(data).toEqual(['docs', 'a b/c.png']);
        });

        it('sends every method', async () => {
            const api = connect();
            for (const [method, result] of [
                ['GET', api.get('/api/echo')],
                ['POST', api.post('/api/echo')],
                ['PUT', api.put('/api/echo')],
                ['PATCH', api.patch('/api/echo')],
                ['DELETE', api.delete('/api/echo')],
            ] as const) {
                expect(((await result).data as Echo).method).toBe(method);
            }
        });

        it('reads the client headers for each request, and lets a request replace them', async () => {
            let token = 'one';
            const api = connect({
                headers: async () => ({ authorization: token, 'x-app': 'web' }),
            });
            const first = (await api.get('/api/echo')).data as Echo;
            expect(first.headers.authorization).toBe('one');
            token = 'two';
            const second = (
                await api.get('/api/echo', { headers: { 'X-App': 'mobile' } })
            ).data as Echo;
            expect(second.headers.authorization).toBe('two');
            expect(second.headers['x-app']).toBe('mobile');
        });

        it('sends raw bodies as they are, and strings as JSON', async () => {
            const api = connect();
            const raw = (
                await api.post('/api/echo', {
                    body: new URLSearchParams({ a: '1' }),
                })
            ).data as Echo;
            expect(raw.text).toBe('a=1');
            expect(raw.headers['content-type']).toContain(
                'application/x-www-form-urlencoded'
            );
            const text = (await api.post('/api/echo', { body: 'hi' }))
                .data as Echo;
            expect(text.text).toBe('"hi"');
            expect(text.headers['content-type']).toBe('application/json');
        });

        it('returns text, and nothing for an empty response', async () => {
            const api = connect();
            const get = (kind: string) =>
                api.get('/api/kind/:kind', { params: { kind } });
            expect((await get('text')).data).toBe('hello');
            const empty = await get('empty');
            expect(empty.ok).toBe(true);
            expect(empty.data).toBeUndefined();
        });

        it('leaves files and event streams unread', async () => {
            const api = connect();
            const file = await api.get('/api/kind/:kind', {
                params: { kind: 'file' },
            });
            expect(file.data).toBeUndefined();
            expect(await file.response.bytes()).toEqual(
                new Uint8Array([1, 2, 3])
            );
            const stream = await api.get('/api/kind/:kind', {
                params: { kind: 'sse' },
            });
            expect(stream.data).toBeUndefined();
            expect(await stream.response.text()).toContain('data: hi');
        });

        it('turns an error page into problem details', async () => {
            const result = await connect().get('/api/kind/:kind', {
                params: { kind: 'html' },
            });
            expect(result.error).toMatchObject({
                status: 502,
                detail: '<h1>Bad gateway</h1>',
            });
            expect(result.error?.title).toBeString();
        });

        it('throws on a success body that is not valid JSON', async () => {
            expect(
                connect().get('/api/kind/:kind', { params: { kind: 'broken' } })
            ).rejects.toThrow('not valid JSON');
        });
    });

run('in process, through createTestApp', (options) =>
    createClient<Api>('http://localhost', {
        ...options,
        fetch: createTestApp(createApp()).request,
    })
);

describe('over HTTP', () => {
    let url = '';
    const app = createApp();
    beforeAll(async () => {
        const log = spyOn(console, 'log').mockImplementation(() => {});
        const port = freePort();
        await app.serve(port);
        log.mockRestore();
        url = `http://localhost:${port}/`;
    });
    afterAll(() => app.stop());

    run('with the global fetch', (options) => createClient<Api>(url, options));

    it('throws when aborted', async () => {
        expect(
            createClient<Api>(url).get('/api/echo', {
                signal: AbortSignal.abort(),
            })
        ).rejects.toThrow();
    });
});

describe('request building', () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const api = createClient<Api>('', {
        init: { credentials: 'include', cache: 'no-store' },
        fetch: async (url, init) => {
            calls.push({ url, init });
            return new Response();
        },
    });

    it('supports the same origin, and merges fetch options', async () => {
        await api.get('/api/echo', {
            query: { a: undefined, b: null, c: false, d: 0 },
            init: { cache: 'reload' },
        });
        expect(calls.at(-1)!.url).toBe('/api/echo?c=false&d=0');
        expect(calls.at(-1)!.init.credentials).toBe('include');
        expect(calls.at(-1)!.init.cache).toBe('reload');
    });

    it('refuses values that would point the URL at another route', async () => {
        const before = calls.length;
        for (const kind of ['', '.', '..']) {
            expect(
                api.get('/api/kind/:kind', { params: { kind } })
            ).rejects.toThrow('Path param "kind" cannot be');
        }
        expect(
            api.get('/api/files/*', { wildcardParams: ['a', '..', 'b'] })
        ).rejects.toThrow('cannot be ".."');
        expect(
            api.get('/api/files/*', { wildcardParams: [] })
        ).rejects.toThrow('at least one item');
        await Bun.sleep(0);
        expect(calls.length).toBe(before);
    });

    it('refuses objects in the query', async () => {
        expect(
            api.get('/api/echo', { query: { filter: { a: 1 } } })
        ).rejects.toThrow('"filter" must be a string');
    });
});

it('bundles without server code or a schema library', async () => {
    const build = await Bun.build({
        entrypoints: [`${import.meta.dir}/../../src/client/index.ts`],
        target: 'browser',
        minify: true,
    });
    expect(build.success).toBe(true);
    expect((await build.outputs[0]!.text()).length).toBeLessThan(4000);
});
