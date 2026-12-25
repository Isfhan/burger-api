/**
 * Type tests: `tsc` checks this file, and every `@ts-expect-error` line must
 * really be an error.
 */
import { expect, test } from 'bun:test';
import { z } from 'zod';
import * as v from 'valibot';
import { type } from 'arktype';
import { createClient } from '../../src/client/index.js';
import type {
    ApiBody,
    ApiData,
    ApiRoute,
    ProblemDetails,
} from '../../src/client/index.js';

type Equal<A, B> =
    (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
        ? true
        : false;
const same = <A, B>(_: Equal<A, B>) => {};

const User = z.object({ id: z.string(), name: z.string() });
const users = {
    GET: {
        query: z.object({
            page: z.coerce.number().optional(),
            tags: z.array(z.string()).optional(),
        }),
        response: { 200: z.array(User) },
    },
    POST: {
        body: z.object({ name: z.string(), role: z.string().default('user') }),
        response: { 201: User, 409: z.object({ taken: z.string() }) },
    },
};
const user = {
    GET: { params: z.object({ id: z.string() }), response: { '2xx': User } },
};
const search = {
    GET: { query: z.object({ q: z.string(), limit: z.coerce.number() }) },
};
const upload = {
    POST: { form: z.object({ title: z.string(), file: z.instanceof(File) }) },
};
const other = {
    POST: {
        body: v.object({ age: v.number() }),
        response: { 200: type({ total: 'number' }) },
    },
};
const secure = {
    GET: { headers: z.object({ 'x-key': z.string() }) },
};

interface Api {
    '/api/users': ApiRoute<'GET' | 'POST', typeof users>;
    '/api/users/:id': ApiRoute<'GET' | 'DELETE', typeof user>;
    '/api/search': ApiRoute<'GET', typeof search>;
    '/api/upload': ApiRoute<'POST', typeof upload>;
    '/api/other': ApiRoute<'POST', typeof other>;
    '/api/secure': ApiRoute<'GET', typeof secure>;
    '/api/files/*': ApiRoute<'GET'>;
    '/api/plain/:a/x/:b': ApiRoute<'GET'>;
}

const api = createClient<Api>('http://localhost');

// Never runs: only its types matter.
async function _types() {
    const list = await api.get('/api/users');
    if (list.ok) {
        same<typeof list.data, { id: string; name: string }[]>(true);
        // @ts-expect-error wrong response field
        list.data[0]?.nmae;
    } else {
        same<typeof list.error, ProblemDetails>(true);
    }
    await api.get('/api/users', { query: { page: 2, tags: ['a'] } });
    await api.get('/api/users', { query: { page: '2' } });
    // @ts-expect-error wrong query field
    await api.get('/api/users', { query: { pag: 2 } });
    // @ts-expect-error wrong type of a coerced field
    await api.get('/api/users', { query: { page: true } });
    // @ts-expect-error GET has no body
    await api.get('/api/users', { body: {} });

    const created = await api.post('/api/users', { body: { name: 'Ada' } });
    if (created.status === 201) {
        same<typeof created.data, { id: string; name: string }>(true);
    } else if (created.status === 409) {
        same<typeof created.error, { taken: string }>(true);
    } else {
        same<typeof created.error, ProblemDetails>(true);
    }
    // @ts-expect-error wrong body field
    await api.post('/api/users', { body: { nam: 'Ada' } });
    // @ts-expect-error extra body field
    await api.post('/api/users', { body: { name: 'Ada', x: 1 } });
    // @ts-expect-error the body is required
    await api.post('/api/users');
    // @ts-expect-error unknown path
    await api.get('/api/user');
    // @ts-expect-error the route has no PUT
    await api.put('/api/users', {});

    // Destructuring narrows too.
    const { data, error } = await api.get('/api/users/:id', {
        params: { id: '1' },
    });
    if (error) same<typeof error, ProblemDetails>(true);
    else same<typeof data, { id: string; name: string }>(true);
    // @ts-expect-error params are required
    await api.get('/api/users/:id');
    // @ts-expect-error wrong param name
    await api.get('/api/users/:id', { params: { uid: '1' } });
    await api.delete('/api/users/:id', { params: { id: 1 } });

    // @ts-expect-error q and limit are required
    await api.get('/api/search');
    // @ts-expect-error a required coerced field cannot be left out
    await api.get('/api/search', { query: { q: 'x' } });
    const found = await api.get('/api/search', {
        query: { q: 'x', limit: 5 },
    });
    if (found.ok) same<typeof found.data, unknown>(true);

    await api.post('/api/upload', {
        form: { title: 't', file: new File([], 'a') },
    });
    // @ts-expect-error a form route takes no JSON body
    await api.post('/api/upload', { body: {} });

    const mixed = await api.post('/api/other', { body: { age: 1 } });
    if (mixed.ok) same<typeof mixed.data, { total: number }>(true);
    // @ts-expect-error wrong valibot field
    await api.post('/api/other', { body: { ag: 1 } });

    // Declared headers are not required here: the client may set them.
    await api.get('/api/secure');
    await api.get('/api/secure', { headers: { 'x-key': 'k', other: 'o' } });
    // @ts-expect-error wrong header type
    await api.get('/api/secure', { headers: { 'x-key': 1 } });

    await api.get('/api/files/*', { wildcardParams: ['a', 'b.png'] });
    // @ts-expect-error wildcardParams are required
    await api.get('/api/files/*');
    await api.get('/api/plain/:a/x/:b', { params: { a: 1, b: 'two' } });
    // @ts-expect-error b is missing
    await api.get('/api/plain/:a/x/:b', { params: { a: 1 } });

    same<ApiData<Api, 'GET', '/api/users'>, { id: string; name: string }[]>(
        true
    );
    same<
        ApiBody<Api, 'POST', '/api/users'>,
        { name: string; role?: string | undefined }
    >(true);
}

test('the type tests are checked by tsc', () => {
    expect(_types).toBeFunction();
});
