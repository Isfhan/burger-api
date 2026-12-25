/** The BurgerAPI MCP server: six tools over the project in `cwd`. */
import { McpServer } from '@modelcontextprotocol/server';
import {
    buildInspectResult,
    readDevLog,
    readDevState,
    runChecks,
    type DevState,
} from '@burger-api/cli/api';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import * as z from 'zod';
import pkg from '../package.json' with { type: 'json' };

/** Longest response body `call_route` returns, in characters. */
const MAX_BODY = 50_000;
const CALL_TIMEOUT_MS = 15_000;

const NOT_RUNNING =
    'The dev server is not running. Start it in the project folder with `burger-api dev`, then try again.';

const INSTRUCTIONS = `Tools for the BurgerAPI project in this folder.
Start with project_info. Use list_routes to see the routes, and call_route to try one on the running dev server (\`burger-api dev\`).
After a change, check get_dev_logs for errors and run_doctor for project problems.
To call the API from a frontend, run \`burger-api generate client\` and use onetype from burger-api/client: paths, body and reply are typed.
The docs for the installed version are in node_modules/burger-api/dist/docs/README.md.`;

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

function text(value: unknown): ToolResult {
    const out = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    return { content: [{ type: 'text', text: out }] };
}

function fail(message: string): ToolResult {
    return { content: [{ type: 'text', text: message }], isError: true };
}

/** Runs a tool body and turns a thrown error into an error result. */
async function safely(run: () => Promise<ToolResult> | ToolResult): Promise<ToolResult> {
    try {
        return await run();
    } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
    }
}

function readJson(file: string): Record<string, any> | undefined {
    try {
        return JSON.parse(readFileSync(file, 'utf8'));
    } catch {
        return undefined;
    }
}

function devServer(state: DevState | undefined) {
    if (!state) return { running: false, hint: NOT_RUNNING };
    return {
        running: state.status === 'running',
        status: state.status,
        url: `http://127.0.0.1:${state.port}`,
        port: state.port,
        entry: state.entry,
        startedAt: state.startedAt,
        lastExit: state.lastExit,
    };
}

/** URL on the running dev server, or an error. Never another host. */
function devUrl(cwd: string, path: string): URL | string {
    const state = readDevState(cwd);
    if (!state) return NOT_RUNNING;
    if (state.status !== 'running') {
        return 'The dev server crashed. Read get_dev_logs for the error, fix it and save; `burger-api dev` restarts on file changes.';
    }
    if (!path.startsWith('/') || path.startsWith('//')) {
        return `The path must start with a single "/", for example /api/users. Got "${path}".`;
    }
    // Built from the port only: dev.json is a project file, so its url is
    // never trusted to pick the host.
    const port = Number(state.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return 'The dev server state in .burger/dev.json is invalid. Restart `burger-api dev`.';
    }
    const base = new URL(`http://127.0.0.1:${port}`);
    const url = new URL(path, base);
    if (url.origin !== base.origin) {
        return 'Only the local dev server can be called.';
    }
    return url;
}

export function createServer(cwd: string): McpServer {
    const server = new McpServer(
        { name: 'burger-api', title: 'BurgerAPI', version: pkg.version },
        { capabilities: { tools: {} }, instructions: INSTRUCTIONS }
    );

    server.registerTool(
        'project_info',
        {
            title: 'Project info',
            description:
                'Project name, installed burger-api version, entry file, where the docs are, and whether the dev server is running (with its URL).',
            annotations: { readOnlyHint: true, openWorldHint: false },
        },
        () =>
            safely(() => {
                const project = readJson(join(cwd, 'package.json'));
                if (!project) {
                    return fail('No package.json here. Run the MCP server from the BurgerAPI project folder.');
                }
                const installed = readJson(join(cwd, 'node_modules', 'burger-api', 'package.json'));
                const docs = join('node_modules', 'burger-api', 'dist', 'docs', 'README.md');
                const entry = ['src/index.ts', 'src/index.js', 'src/index.mjs'].find((f) =>
                    existsSync(join(cwd, f))
                );
                return text({
                    name: project.name,
                    burgerApi: {
                        wanted: project.dependencies?.['burger-api'] ?? project.devDependencies?.['burger-api'],
                        installed: installed?.version,
                    },
                    mcpServer: pkg.version,
                    entry,
                    docs: existsSync(join(cwd, docs)) ? docs : undefined,
                    devServer: devServer(readDevState(cwd)),
                });
            })
    );

    server.registerTool(
        'list_routes',
        {
            title: 'List routes',
            description:
                'Every API, page and WebSocket route found from the files on disk, with methods and which convention files (schema, openapi, hooks, config) each route has, plus global hooks and plugins. Works without the dev server.',
            annotations: { readOnlyHint: true, openWorldHint: false },
        },
        () => safely(async () => text(await buildInspectResult(cwd)))
    );

    server.registerTool(
        'run_doctor',
        {
            title: 'Run doctor',
            description:
                'Checks the project for problems: runtime versions, files, route conflicts, invalid convention files, ecosystem setup. Same checks as `burger-api doctor`. Works without the dev server.',
            annotations: { readOnlyHint: true, openWorldHint: false },
        },
        () =>
            safely(async () => {
                const checks = await runChecks(cwd);
                const errorCount = checks.filter((c) => !c.pass).length;
                return text({ ok: errorCount === 0, errorCount, checks });
            })
    );

    server.registerTool(
        'get_dev_logs',
        {
            title: 'Get dev server logs',
            description:
                'Recent output of `burger-api dev` (startup errors, crashes, request logs, console.log from routes). Read it after a change to see whether the server restarted cleanly.',
            inputSchema: z.object({
                lines: z.number().int().min(1).max(500).default(100).describe('How many of the last lines to return.'),
            }),
            annotations: { readOnlyHint: true, openWorldHint: false },
        },
        ({ lines }) =>
            safely(() => {
                const log = readDevLog(cwd, lines);
                if (log.length === 0) {
                    return text(readDevState(cwd) ? 'The dev server has not printed anything yet.' : NOT_RUNNING);
                }
                return text(log.join('\n'));
            })
    );

    server.registerTool(
        'get_openapi',
        {
            title: 'Get OpenAPI spec',
            description:
                'The OpenAPI 3.1 document the running dev server generates from the routes and schemas: paths, parameters, request bodies and responses.',
            inputSchema: z.object({
                path: z.string().default('/openapi.json').describe('Spec path, if changed in openapi.config.ts.'),
            }),
            annotations: { readOnlyHint: true, openWorldHint: false },
        },
        ({ path }) =>
            safely(async () => {
                const url = devUrl(cwd, path);
                if (typeof url === 'string') return fail(url);
                const res = await fetch(url, { signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
                if (res.status === 404) {
                    return fail(`No spec at ${path}. OpenAPI may be off, or served at another path set in openapi.config.ts.`);
                }
                if (res.status === 401) return fail('The spec needs docsAuth credentials (set in openapi.config.ts).');
                if (!res.ok) return fail(`The spec request returned ${res.status}.`);
                return text(await res.text());
            })
    );

    server.registerTool(
        'call_route',
        {
            title: 'Call a route',
            description:
                'Sends one HTTP request to the running dev server on 127.0.0.1 and returns the status, headers and body. Only the local dev server, never another host. Use it to check a route after a change.',
            inputSchema: z.object({
                method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']),
                path: z.string().describe('Path starting with "/", for example /api/users/42.'),
                query: z.record(z.string(), z.string()).optional().describe('Query string values.'),
                headers: z.record(z.string(), z.string()).optional(),
                body: z
                    .unknown()
                    .optional()
                    .describe('Request body. A string is sent as is; anything else is sent as JSON.'),
            }),
            annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
        },
        ({ method, path, query, headers, body }) =>
            safely(async () => {
                const url = devUrl(cwd, path);
                if (typeof url === 'string') return fail(url);
                for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);

                const requestHeaders = new Headers(headers);
                let payload: string | undefined;
                if (body !== undefined) {
                    payload = typeof body === 'string' ? body : JSON.stringify(body);
                    if (!requestHeaders.has('content-type')) {
                        requestHeaders.set('content-type', typeof body === 'string' ? 'text/plain' : 'application/json');
                    }
                }

                const started = performance.now();
                const res = await fetch(url, {
                    method,
                    headers: requestHeaders,
                    body: payload,
                    redirect: 'manual',
                    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
                });
                const ms = Math.round(performance.now() - started);
                let responseBody = await res.text();
                if (responseBody.length > MAX_BODY) {
                    responseBody = `${responseBody.slice(0, MAX_BODY)}\n[cut: ${responseBody.length} characters in total]`;
                }
                const lines = [`HTTP ${res.status} ${res.statusText} (${ms} ms)`];
                res.headers.forEach((value, key) => lines.push(`${key}: ${value}`));
                return text(`${lines.join('\n')}\n\n${responseBody}`);
            })
    );

    return server;
}
