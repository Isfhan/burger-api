/**
 * The `form` schema slot validates `multipart/form-data` and
 * `application/x-www-form-urlencoded` bodies into `ctx.validated.form`.
 * Routes opt in per method; `body` stays JSON-only.
 */
import { describe, it, expect } from 'bun:test';
import { z } from 'zod';
import { Burger, toFetchHandler, defineRoute } from '../../src/index';
import type { InferValidated } from '../../src/types/inference';

const formSchema = {
    POST: {
        form: z.object({
            name: z.string(),
            avatar: z.file().max(1000).mime(['image/png']).optional(),
            tags: z.array(z.string()).optional(),
        }),
    },
};

function app(extra: Record<string, unknown> = {}) {
    return new Burger({
        apiRoutes: [
            {
                path: '/api/form',
                handlers: {
                    POST: (ctx: any) => {
                        const { name, avatar, tags } = ctx.validated.form;
                        return Response.json({
                            name,
                            tags,
                            file: avatar
                                ? { name: avatar.name, size: avatar.size }
                                : null,
                            isFile: avatar instanceof File,
                        });
                    },
                },
                schema: formSchema,
            },
            {
                path: '/api/again',
                handlers: {
                    POST: async (ctx: any) => {
                        const fd = await ctx.formData();
                        return Response.json({
                            validated: ctx.validated.form.name,
                            raw: fd.get('name'),
                        });
                    },
                },
                schema: { POST: { form: z.object({ name: z.string() }) } },
            },
            {
                path: '/api/coerce',
                handlers: {
                    POST: (ctx: any) =>
                        Response.json({ n: ctx.validated.form.n }),
                },
                schema: {
                    coerce: true,
                    POST: { form: z.object({ n: z.number() }) },
                },
            },
            {
                path: '/api/json',
                handlers: { POST: (ctx: any) => Response.json(ctx.validated.body) },
                schema: { POST: { body: z.object({ name: z.string() }) } },
            },
        ] as any,
        ...extra,
    });
}

const png = (size: number) =>
    new File([new Uint8Array(size)], 'a.png', { type: 'image/png' });

async function post(path: string, body: BodyInit, headers?: HeadersInit) {
    const fetch = await toFetchHandler(app());
    return fetch(
        new Request(`http://x${path}`, { method: 'POST', body, headers })
    );
}

describe('form slot', () => {
    it('validates multipart fields and files', async () => {
        const fd = new FormData();
        fd.set('name', 'Ada');
        fd.set('avatar', png(10));
        const res = await post('/api/form', fd);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            name: 'Ada',
            file: { name: 'a.png', size: 10 },
            isFile: true,
        });
    });

    it('validates urlencoded forms', async () => {
        const res = await post('/api/form', 'name=Ada', {
            'content-type': 'application/x-www-form-urlencoded',
        });
        expect(res.status).toBe(200);
        expect((await res.json()).name).toBe('Ada');
    });

    it('turns a repeated field into an array', async () => {
        const fd = new FormData();
        fd.set('name', 'Ada');
        fd.append('tags', 'a');
        fd.append('tags', 'b');
        const res = await post('/api/form', fd);
        expect((await res.json()).tags).toEqual(['a', 'b']);
    });

    it('rejects invalid form data with 422', async () => {
        const fd = new FormData();
        fd.set('avatar', png(10));
        const res = await post('/api/form', fd);
        expect(res.status).toBe(422);
        expect(JSON.stringify(await res.json())).toContain('name');
    });

    it('rejects a file that breaks the schema with 422', async () => {
        const fd = new FormData();
        fd.set('name', 'Ada');
        fd.set('avatar', png(5000));
        const res = await post('/api/form', fd);
        expect(res.status).toBe(422);
    });

    it('rejects JSON on a form route with 415', async () => {
        const res = await post('/api/form', '{"name":"Ada"}', {
            'content-type': 'application/json',
        });
        expect(res.status).toBe(415);
        const body = await res.json();
        expect(body.detail).toContain('multipart/form-data');
        expect(body.detail).not.toContain('—');
    });

    it('keeps body routes JSON-only', async () => {
        const res = await post('/api/json', 'name=Ada', {
            'content-type': 'application/x-www-form-urlencoded',
        });
        expect(res.status).toBe(415);
        expect((await res.json()).detail).not.toContain('—');
    });

    it('lets the handler read ctx.formData() after validation', async () => {
        const fd = new FormData();
        fd.set('name', 'Ada');
        const res = await post('/api/again', fd);
        expect(await res.json()).toEqual({ validated: 'Ada', raw: 'Ada' });
    });

    it('coerces form fields when coerce is on', async () => {
        const res = await post('/api/coerce', 'n=42', {
            'content-type': 'application/x-www-form-urlencoded',
        });
        expect(await res.json()).toEqual({ n: 42 });
    });

    it('refuses a method with both body and form', async () => {
        const bad = new Burger({
            apiRoutes: [
                {
                    path: '/api/both',
                    handlers: { POST: () => new Response('x') },
                    schema: {
                        POST: {
                            body: z.object({}),
                            form: z.object({}),
                        },
                    },
                },
            ] as any,
        });
        await expect(bad.fetchHandler()).rejects.toThrow(/body.*form/);
    });

    it('documents the form in OpenAPI as multipart with a file field', async () => {
        const res = await (await toFetchHandler(app()))(
            new Request('http://x/openapi.json')
        );
        const spec = await res.json();
        const content = spec.paths['/api/form'].post.requestBody.content;
        expect(Object.keys(content).sort()).toEqual([
            'application/x-www-form-urlencoded',
            'multipart/form-data',
        ]);
        const avatar =
            content['multipart/form-data'].schema.properties.avatar;
        expect(avatar.format).toBe('binary');
    });

    it('types ctx.validated.form from the schema', () => {
        type V = InferValidated<typeof formSchema.POST>;
        const check: V['form'] = { name: 'x' };
        expect(check.name).toBe('x');
        const handler = defineRoute(formSchema.POST, (ctx) => {
            const name: string = ctx.validated.form.name;
            return new Response(name);
        });
        expect(typeof handler).toBe('function');
    });
});
