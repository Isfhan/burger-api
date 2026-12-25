/**
 * generate command templates and route scaffolding.
 */
import { describe, it, expect } from 'bun:test';
import { mkdir, readFile, readdir, writeFile } from 'fs/promises';
import { join } from 'path';
import {
    generateRouteFiles,
    generateHookTemplate,
    generatePluginTemplate,
    generateWsFiles,
    toIdentifier,
} from '../src/utils/templates';
import {
    validateComponentName,
    validateRoutePath,
} from '../src/commands/generate';
import { makeTempDir, removeDir, runCli } from './test-utils';

/** Minimal project for the real `generate` command. */
async function setupProject(dir: string): Promise<void> {
    await writeFile(
        join(dir, 'package.json'),
        JSON.stringify({
            name: 'generate-fixture',
            dependencies: { 'burger-api': '^1.0.0-beta' },
        })
    );
    await mkdir(join(dir, 'src', 'api'), { recursive: true });
    await writeFile(join(dir, 'src', 'index.ts'), 'export {};');
}

describe('generateRouteFiles', () => {
    it('generates all convention files by default', () => {
        const files = generateRouteFiles('users');
        expect(files['route.ts']).toBeDefined();
        expect(files['schema.ts']).toBeDefined();
        expect(files['openapi.ts']).toBeDefined();
        expect(files['hooks.ts']).toBeDefined();
        expect(files['config.ts']).toBeDefined();
    });

    it('route.ts contains GET handler', () => {
        const files = generateRouteFiles('users');
        expect(files['route.ts']).toContain('export const GET = defineRoute(');
        expect(files['route.ts']).toContain('ctx.validated.query');
        expect(files['route.ts']).toContain('Response.json');
    });

    it('schema.ts contains Zod import and GET export', () => {
        const files = generateRouteFiles('users');
        expect(files['schema.ts']).toContain("import { z } from 'zod'");
        expect(files['schema.ts']).toContain('export const GET');
    });

    it('schema.ts types the response, so the typed client knows it', () => {
        expect(generateRouteFiles('users')['schema.ts']).toContain(
            '200: z.object({ message: z.string() }),'
        );
        expect(generateRouteFiles('users/[id]')['schema.ts']).toContain(
            '200: z.object({ id: z.string() }),'
        );
    });

    it('openapi.ts contains route name in summary and tags', () => {
        const files = generateRouteFiles('users');
        expect(files['openapi.ts']).toContain('summary: "users endpoint"');
        expect(files['openapi.ts']).toContain('tags: ["users"]');
    });

    it('hooks.ts contains beforeRoute hook', () => {
        const files = generateRouteFiles('users');
        expect(files['hooks.ts']).toContain(
            'export async function beforeRoute'
        );
        expect(files['hooks.ts']).toContain('BurgerContext');
    });

    it('config.ts follows the app auth: auth: false is only a comment', () => {
        for (const [file, lang] of [
            ['config.ts', 'ts'],
            ['config.js', 'js'],
        ] as const) {
            const config = generateRouteFiles('users', {}, lang)[file]!;
            expect(config).toContain('// auth: false');
            expect(config).not.toMatch(/^\s*auth: false/m);
        }
    });

    it('respects --no-schema flag', () => {
        const files = generateRouteFiles('users', { schema: false });
        expect(files['schema.ts']).toBeUndefined();
        expect(files['route.ts']).toBeDefined();
    });

    it('respects --no-openapi flag', () => {
        const files = generateRouteFiles('users', { openapi: false });
        expect(files['openapi.ts']).toBeUndefined();
    });

    it('respects --no-hooks flag', () => {
        const files = generateRouteFiles('users', { hooks: false });
        expect(files['hooks.ts']).toBeUndefined();
    });

    it('respects --no-config flag', () => {
        const files = generateRouteFiles('users', { config: false });
        expect(files['config.ts']).toBeUndefined();
    });

    it('respects multiple --no-* flags', () => {
        const files = generateRouteFiles('users', {
            schema: false,
            openapi: false,
            hooks: false,
            config: false,
        });
        expect(Object.keys(files)).toEqual(['route.ts']);
    });

    it('handles nested route paths like products/[id]', () => {
        const files = generateRouteFiles('products/[id]');
        expect(files['route.ts']).toBeDefined();
        // Tag is the resource, not the raw path.
        expect(files['openapi.ts']).toContain('tags: ["products"]');
        expect(files['openapi.ts']).toContain('summary: "Get products by id"');
    });

    it('dynamic segments get a params schema and typed ctx.validated.params', () => {
        const files = generateRouteFiles('users/[id]');
        expect(files['schema.ts']).toContain('params: z.object({');
        expect(files['schema.ts']).toContain('id: z.string(),');
        expect(files['route.ts']).toContain(
            'const { id } = ctx.validated.params;'
        );
        const js = generateRouteFiles('orgs/[orgId]/users/[userId]', {}, 'js');
        expect(js['schema.js']).toContain('orgId: z.string(),');
        expect(js['schema.js']).toContain('userId: z.string(),');
        expect(js['route.js']).toContain(
            'const { orgId, userId } = ctx.validated.params;'
        );
    });
});

describe('generateHookTemplate', () => {
    it('generates a hook factory with the given name', () => {
        const content = generateHookTemplate('cors');
        expect(content).toContain('export function cors()');
        expect(content).toContain('BurgerContext');
        expect(content).toContain('Import and register in src/hooks.ts');
    });

    it('includes JSDoc with hook name', () => {
        const content = generateHookTemplate('rateLimiter');
        expect(content).toContain('* rateLimiter hook factory');
    });
});

describe('generatePluginTemplate', () => {
    it('generates a plugin with the given name', () => {
        const content = generatePluginTemplate('jwt');
        expect(content).toContain('name: "jwt"');
        expect(content).toContain('Plugin');
        expect(content).toContain('Import and register in src/plugins.ts');
    });

    it('points services at providers.ts (plugins are for hooks)', () => {
        const ts = generatePluginTemplate('jwt');
        expect(ts).toContain('Plugins add hooks');
        expect(ts).toContain('src/providers.ts via burger.provide()');

        const js = generatePluginTemplate('jwt', 'js');
        expect(js).toContain('Plugins add hooks');
        expect(js).toContain('src/providers.js via burger.provide()');
    });

    it('capitalizes the class name', () => {
        const content = generatePluginTemplate('jwt');
        expect(content).toContain('export const Jwt');
    });

    it('includes hooks object', () => {
        const content = generatePluginTemplate('session');
        expect(content).toContain('hooks: {');
    });
});

describe('toIdentifier', () => {
    it('camelCases kebab/snake names and PascalCases on request', () => {
        expect(toIdentifier('rate-limit')).toBe('rateLimit');
        expect(toIdentifier('my_plugin')).toBe('myPlugin');
        expect(toIdentifier('my-plugin', true)).toBe('MyPlugin');
        expect(toIdentifier('2fa')).toBe('_2fa');
    });

    it('plugin template exports the same identifier generate prints', () => {
        expect(generatePluginTemplate('my-plugin')).toContain(
            'export const MyPlugin: Plugin'
        );
    });
});

describe('validateRoutePath / validateComponentName', () => {
    it('accepts normal, dynamic, group and wildcard paths', () => {
        for (const p of ['users', 'products/[id]', '(admin)/stats', 'files/[...]']) {
            expect(validateRoutePath(p)).toBeUndefined();
        }
    });

    it('rejects traversal, absolute paths and whitespace', () => {
        expect(validateRoutePath('../../x')).toContain('..');
        expect(validateRoutePath('a/../../b')).toContain('..');
        expect(validateRoutePath('/abs')).toContain('relative');
        expect(validateRoutePath('C:/abs')).toContain('relative');
        expect(validateRoutePath('with space')).toContain('spaces');
    });

    it('rejects named wildcards with a pointer to [...]', () => {
        const err = validateRoutePath('files/[...path]');
        expect(err).toContain('[...]');
        expect(err).toContain('not supported');
    });

    it('rejects non-identifier dynamic segments', () => {
        expect(validateRoutePath('users/[user-id]')).toContain('identifier');
    });

    it('component names must be simple kebab/camel names', () => {
        expect(validateComponentName('rate-limit')).toBeUndefined();
        expect(validateComponentName('myHook')).toBeUndefined();
        expect(validateComponentName('../../x')).toContain('Invalid name');
        expect(validateComponentName('a/b')).toContain('Invalid name');
        expect(validateComponentName('1abc')).toContain('Invalid name');
    });
});

describe('generate route files to disk', () => {
    it('writes all files to the target directory', async () => {
        const dir = makeTempDir('burger-generate-');
        try {
            await setupProject(dir);

            const { exitCode, stdout } = await runCli(
                ['generate', 'route', 'users'],
                { cwd: dir }
            );
            expect(exitCode).toBe(0);
            expect(stdout).toContain('created');

            const targetDir = join(dir, 'src', 'api', 'users');
            const written = await readdir(targetDir);
            expect(written).toContain('route.ts');
            expect(written).toContain('schema.ts');
            expect(written).toContain('openapi.ts');
            expect(written).toContain('hooks.ts');
            expect(written).toContain('config.ts');

            const routeContent = await readFile(
                join(targetDir, 'route.ts'),
                'utf-8'
            );
            expect(routeContent).toContain('export const GET = defineRoute(');
        } finally {
            removeDir(dir);
        }
    });

    it('refuses when the target directory already exists', async () => {
        const dir = makeTempDir('burger-generate-');
        try {
            await setupProject(dir);

            const first = await runCli(['generate', 'route', 'users'], {
                cwd: dir,
            });
            expect(first.exitCode).toBe(0);

            const second = await runCli(['generate', 'route', 'users'], {
                cwd: dir,
            });
            expect(second.exitCode).not.toBe(0);
            expect(second.stdout + second.stderr).toContain('already exists');
        } finally {
            removeDir(dir);
        }
    });

    it('rejects a path traversal name', async () => {
        const dir = makeTempDir('burger-generate-');
        try {
            await setupProject(dir);

            const { exitCode, stdout, stderr } = await runCli(
                ['generate', 'route', '../evil'],
                { cwd: dir }
            );
            expect(exitCode).not.toBe(0);
            expect(stdout + stderr).toContain('".."');
        } finally {
            removeDir(dir);
        }
    });

    it('generate ws writes the WebSocket convention files to disk', async () => {
        const dir = makeTempDir('burger-generate-ws-');
        try {
            await setupProject(dir);

            const { exitCode, stdout } = await runCli(
                ['generate', 'ws', 'chat'],
                { cwd: dir }
            );
            expect(exitCode).toBe(0);
            expect(stdout).toContain('WebSocket route "chat" created');

            const targetDir = join(dir, 'src', 'websocket', 'chat');
            const written = await readdir(targetDir);
            expect(written).toContain('ws.ts');
            expect(written).toContain('hooks.ts');
            expect(written).toContain('config.ts');
            expect(await readFile(join(targetDir, 'ws.ts'), 'utf-8')).toContain(
                'export function open'
            );
        } finally {
            removeDir(dir);
        }
    });
});

describe('generate — JavaScript (--lang js)', () => {
    it('generateRouteFiles emits .js files with JSDoc', () => {
        const files = generateRouteFiles('users', {}, 'js');
        expect(files['route.js']).toBeDefined();
        expect(files['schema.js']).toBeDefined();
        expect(files['openapi.js']).toBeDefined();
        expect(files['hooks.js']).toBeDefined();
        expect(files['config.js']).toBeDefined();
        expect(files['route.ts']).toBeUndefined();
        expect(files['route.js']).toContain('defineRoute(GetSchema, (ctx) =>');
        expect(files['route.js']).not.toContain(': BurgerContext');
    });

    it('generateHookTemplate is type-annotation-free for JS but JSDoc-types ctx', () => {
        const js = generateHookTemplate('cors', 'js');
        expect(js).toContain('export function cors()');
        expect(js).toContain('src/hooks.js');
        expect(js).not.toContain(': import(');
        // checkJs + noImplicitAny: ctx must be typed via JSDoc.
        expect(js).toContain("@param {import('burger-api').BurgerContext} ctx");
    });

    it('generateHookTemplate turns kebab-case names into valid identifiers', () => {
        expect(generateHookTemplate('rate-limit')).toContain(
            'export function rateLimit()'
        );
        expect(generateHookTemplate('rate-limit', 'js')).toContain(
            'export function rateLimit()'
        );
    });

    it('generatePluginTemplate uses JSDoc type for JS', () => {
        const js = generatePluginTemplate('jwt', 'js');
        expect(js).toContain("@type {import('burger-api').Plugin}");
        expect(js).toContain('src/plugins.js');
        expect(js).not.toContain('import type');
    });

    it('generateWsFiles emits ws.js with JSDoc', () => {
        const files = generateWsFiles('chat', {}, 'js');
        expect(files['ws.js']).toBeDefined();
        expect(files['hooks.js']).toBeDefined();
        expect(files['config.js']).toBeDefined();
        expect(files['ws.js']).toContain(
            "@param {import('burger-api').BurgerWS} ws"
        );
        expect(files['ws.js']).not.toContain(': BurgerWS');
    });
});

describe('generateWsFiles', () => {
    it('generates all convention files by default', () => {
        const files = generateWsFiles('chat');
        expect(files['ws.ts']).toBeDefined();
        expect(files['hooks.ts']).toBeDefined();
        expect(files['config.ts']).toBeDefined();
    });

    it('ws.ts contains open, message, close handlers', () => {
        const files = generateWsFiles('chat');
        expect(files['ws.ts']).toContain('export function open');
        expect(files['ws.ts']).toContain('export function message');
        expect(files['ws.ts']).toContain('export function close');
        expect(files['ws.ts']).toContain('BurgerWS');
    });

    it('hooks.ts contains onOpen, onMessage, onClose', () => {
        const files = generateWsFiles('chat');
        expect(files['hooks.ts']).toContain('export function onOpen');
        expect(files['hooks.ts']).toContain('export function onMessage');
        expect(files['hooks.ts']).toContain('export function onClose');
    });

    it('config.ts scaffolds a per-route-valid WebSocketConfig, not connection-level options', () => {
        const files = generateWsFiles('chat');
        // maxPayloadLength/idleTimeout are connection-level (Bun.serve-wide);
        // per-route values warn and are ignored, so the template must not
        // scaffold them.
        expect(files['config.ts']).not.toContain('maxPayloadLength');
        expect(files['config.ts']).not.toContain('idleTimeout');
        expect(files['config.ts']).toContain('auth');
        expect(files['config.ts']).toContain('} satisfies WebSocketConfig;');
    });

    it('js variant stamps JSDoc WebSocketConfig on config.js', () => {
        const files = generateWsFiles('chat', {}, 'js');
        expect(files['config.js']).toContain(
            "/** @type {import('burger-api').WebSocketConfig} */"
        );
    });

    it('respects --no-hooks flag', () => {
        const files = generateWsFiles('chat', { hooks: false });
        expect(files['hooks.ts']).toBeUndefined();
        expect(files['ws.ts']).toBeDefined();
        expect(files['config.ts']).toBeDefined();
    });

    it('respects --no-config flag', () => {
        const files = generateWsFiles('chat', { config: false });
        expect(files['config.ts']).toBeUndefined();
        expect(files['ws.ts']).toBeDefined();
        expect(files['hooks.ts']).toBeDefined();
    });

    it('respects multiple --no-* flags', () => {
        const files = generateWsFiles('chat', { hooks: false, config: false });
        expect(Object.keys(files)).toEqual(['ws.ts']);
    });

    it('handles nested paths like notifications/[room]', () => {
        const files = generateWsFiles('notifications/[room]');
        expect(files['ws.ts']).toBeDefined();
        expect(files['ws.ts']).toContain('export function open');
    });
});
