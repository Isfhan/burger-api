/**
 * Pattern routes are matched inside the request URL, without cutting the path
 * out first. The result must not depend on what surrounds the path.
 */
import { describe, expect, it } from 'bun:test';
import { Router } from '../../src/router/router';
import type { BurgerContext } from '../../src/context/context';

const router = new Router({ debug: false });
const show = (ctx: BurgerContext) =>
    Response.json([ctx.route, ctx.params, ctx.wildcardParams, ctx.query]);
router.compile([
    { path: '/users/:id', handlers: { GET: show } },
    { path: '/users/:id/posts/:post', handlers: { GET: show } },
    { path: '/files/*', isWildcard: true, handlers: { GET: show } },
]);
const get = async (url: string, method = 'GET') => {
    const res = await router.fetch(new Request(url, { method }));
    return res.status === 200 ? res.json() : res.status;
};

describe('pattern routes', () => {
    const users = '/users/:id';
    for (const host of ['http://h', 'https://h.io:8443', 'http://[::1]:3000']) {
        it(`match on ${host}`, async () => {
            const at = (path: string, pattern: string, params: object, wild: string[] = [], query = {}) =>
                [{ path, pattern }, params, wild, query];
            expect(await get(`${host}/users/42`)).toEqual(at('/users/42', users, { id: '42' }));
            expect(await get(`${host}/users/1/posts/2`)).toEqual(
                at('/users/1/posts/2', '/users/:id/posts/:post', { id: '1', post: '2' })
            );
            expect(await get(`${host}/files/a/b`)).toEqual(
                at('/files/a/b', '/files/*', {}, ['a', 'b'])
            );
            // A slash or an escape in the query is not part of the path.
            expect(await get(`${host}/users/42?next=/a/b`)).toEqual(
                at('/users/42', users, { id: '42' }, [], { next: '/a/b' })
            );
            expect(await get(`${host}/files/a?x=%2F`)).toEqual(
                at('/files/a', '/files/*', {}, ['a'], { x: '/' })
            );
        });
    }

    it('escapes, repeated and trailing slashes still work', async () => {
        const id = async (url: string) => (await get(url))[1];
        expect(await id('http://h/users/a%20b')).toEqual({ id: 'a b' });
        expect(await id('http://h//users//42')).toEqual({ id: '42' });
        expect(await id('http://h/users/42/')).toEqual({ id: '42' });
    });

    it('unknown paths and methods answer 404 and 405', async () => {
        expect(await get('http://h/users')).toBe(404);
        expect(await get('http://h/users/')).toBe(404);
        expect(await get('http://h')).toBe(404);
        expect(await get('http://h/users/42', 'POST')).toBe(405);
    });
});
