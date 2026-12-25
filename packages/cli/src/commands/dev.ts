/** Dev command — runs the app with hot reload (auto-restart on file changes). */

import { Command } from 'commander';
import { existsSync, statSync, watch, type FSWatcher } from 'fs';
import { dirname, join, relative, resolve } from 'path';
import { resolveEntryFile, validatePort } from '../utils/build/project';
import { CLIENT_TYPES_FILE, refreshClientTypes } from '../utils/client-types';
import { installChildSignalHandlers } from '../utils/child-signals';
import {
    DevLog,
    clearDevState,
    writeDevState,
} from '../utils/dev-state';
import {
    error as logError,
    info,
    newline,
    highlight,
    dim,
} from '../utils/logger';

/** Debounce window that coalesces one save's burst of fs events into a restart. */
const RESTART_DEBOUNCE_MS = 150;

/** A child that exits this soon after (re)start failed to start at all. */
const STARTUP_FAILURE_MS = 1500;

/**
 * Resolve once `port` can be bound again (or after ~2s). On Windows a
 * killed child's socket lingers briefly, so an immediate respawn can hit
 * EADDRINUSE.
 */
async function waitForPortFree(port: number): Promise<void> {
    for (let attempt = 0; attempt < 20; attempt++) {
        try {
            const probe = Bun.serve({
                port,
                fetch: () => new Response(null),
            });
            probe.stop(true);
            return;
        } catch {
            await new Promise((r) => setTimeout(r, 100));
        }
    }
}

/** Folders that never hold app code; changes inside them never restart. */
const IGNORED_DIRS = new Set(['node_modules', '.burger', '.build', '.git']);

/**
 * True for a watcher path inside an ignored folder. When the entry sits at
 * the project root, the watch covers these folders too, and reading or
 * writing them (dependency loads, the dev log) must not restart the app.
 */
export function isIgnoredPath(name: string | null): boolean {
    if (!name) return false;
    const first = name.split(/[\\/]/)[0]!;
    return IGNORED_DIRS.has(first);
}

function isDirectory(path: string): boolean {
    try {
        return statSync(path).isDirectory();
    } catch {
        return false;
    }
}

/**
 * Dev command options
 */
interface DevCommandOptions {
    port?: string;
    file?: string;
}

/**
 * Environment for the dev child process. Defaults `NODE_ENV` to
 * `development` when the caller did not set it, so the framework's default
 * debug output (stacks, response-validation detail) keeps working under
 * `burger-api dev`.
 */
export function devChildEnv(
    port: string,
    watchRoot: string,
    base: Record<string, string | undefined> = process.env
): Record<string, string | undefined> {
    return {
        ...base,
        PORT: port,
        BURGER_API_APP_DIR: watchRoot,
        NODE_ENV: base.NODE_ENV ?? 'development',
    };
}

/** `burger-api dev` — development server with hot reload. */
export const devCommand = new Command('dev')
    .description('Start development server with hot reload')
    .option(
        '-p, --port <port>',
        'Port to run the server on (default: $PORT or 4000)'
    )
    .option(
        '-f, --file <file>',
        'Entry file to run (default: src/index.ts, src/index.js or src/index.mjs)'
    )
    .action(async (options: DevCommandOptions) => {
        const file = resolveEntryFile(options.file);
        const portCheck = validatePort(options.port ?? process.env.PORT ?? '4000');
        if ('error' in portCheck) {
            logError(
                options.port === undefined
                    ? `${portCheck.error} (from $PORT)`
                    : portCheck.error
            );
            process.exit(2);
        }
        const port = portCheck.port;

        if (!existsSync(file)) {
            logError(`Entry file not found: ${file}`);
            info('Make sure you are in the project directory.');
            process.exit(1);
        }

        newline();
        info(
            `Starting development server on ${highlight(`http://localhost:${port}`)}`
        );
        info(`Entry: ${file}`);
        info('Press Ctrl+C to stop');
        dim('File changes will automatically restart the server');
        newline();

        // App dir fallback for the scanners (apiDir/pageDir/wsDir resolve
        // under this when not found at the project root) — also the root
        // watched for restarts.
        const watchRoot = dirname(resolve(file));
        const projectRoot = process.cwd();

        // The app output goes to the terminal and to `.burger/dev.log`, and
        // `.burger/dev.json` says where the server runs (read by the MCP
        // server). Piped output is not a terminal, so keep colors on.
        const devLog = new DevLog(projectRoot);
        const colorEnv =
            process.stdout.isTTY && !process.env.NO_COLOR
                ? { FORCE_COLOR: '1' }
                : {};
        const forward = async (
            stream: ReadableStream<Uint8Array>,
            out: NodeJS.WriteStream
        ): Promise<void> => {
            const decoder = new TextDecoder();
            for await (const chunk of stream) {
                out.write(chunk);
                devLog.push(decoder.decode(chunk, { stream: true }));
            }
        };

        let startedAt = 0;
        const spawnServer = () => {
            startedAt = Date.now();
            // A route mistake is reported by the app itself, so errors here
            // only leave the file as it was.
            void refreshClientTypes(projectRoot, file).catch(() => {});
            const child = Bun.spawn(['bun', file], {
                stdout: 'pipe',
                stderr: 'pipe',
                stdin: 'inherit',
                env: { ...devChildEnv(port, watchRoot), ...colorEnv },
            });
            void forward(child.stdout, process.stdout);
            void forward(child.stderr, process.stderr);
            writeDevState(projectRoot, {
                port: Number(port),
                entry: file,
                status: 'running',
            });
            return child;
        };

        let proc: ReturnType<typeof spawnServer> | undefined;
        let restarting = false;
        let shuttingDown = false;
        let restartTimer: ReturnType<typeof setTimeout> | undefined;
        let watchers: FSWatcher[] = [];
        // Set while the app is down after a crash: the next file change
        // resolves it and the loop below respawns the server.
        let wakeAfterCrash: (() => void) | undefined;

        const requestRestart = (): void => {
            if (shuttingDown) return;
            if (restartTimer) clearTimeout(restartTimer);
            restartTimer = setTimeout(() => {
                if (shuttingDown || restarting) return;
                if (wakeAfterCrash) {
                    const wake = wakeAfterCrash;
                    wakeAfterCrash = undefined;
                    dim('Restarting (file change detected)...');
                    wake();
                    return;
                }
                restarting = true;
                dim('Restarting (file change detected)...');
                proc?.kill();
            }, RESTART_DEBOUNCE_MS);
        };

        const shutdown = (): void => {
            shuttingDown = true;
            newline();
            info('Shutting down server...');
            if (restartTimer) clearTimeout(restartTimer);
            for (const active of watchers) active.close();
            devLog.flush();
            clearDevState(projectRoot);
        };

        // Installed before the first spawn: a signal can never leave a child
        // behind, and `shuttingDown` blocks the restart path. The helper
        // signals whatever `proc` currently is and exits `128 + signal`.
        installChildSignalHandlers({
            getChild: () => proc,
            onSignal: shutdown,
        });

        try {
            proc = spawnServer();

            // Watch the app directory directly instead of `bun --watch`:
            // `--watch` only sees modules already in the entry's import
            // graph, so a brand-new route directory stays invisible (and
            // 404s) until something else forces a restart. Watching
            // recursively for any fs event closes that gap.
            const watchTargets: Array<{ path: string; recursive: boolean }> = [
                { path: watchRoot, recursive: true },
            ];
            // `burger-api add` and `generate hook|plugin` put code users are
            // told to edit in ecosystem/, outside the entry's directory.
            const ecosystemDir = resolve(projectRoot, 'ecosystem');
            const ecosystemWatched = (): boolean =>
                !relative(watchRoot, ecosystemDir).startsWith('..');
            let watchingEcosystem = ecosystemWatched();
            if (!watchingEcosystem && existsSync(ecosystemDir)) {
                watchTargets.push({ path: ecosystemDir, recursive: true });
                watchingEcosystem = true;
            }
            watchers = watchTargets.map((target) =>
                watch(
                    target.path,
                    { recursive: target.recursive },
                    (event, name) => {
                        // dev writes the client types itself; the app never
                        // loads them.
                        if (isIgnoredPath(name) || name === CLIENT_TYPES_FILE) return;
                        // A folder "change" only means it was read or
                        // touched (Windows reports one when the app scans
                        // its routes). Edits name the file itself, and new
                        // or removed files arrive as "rename".
                        if (event === 'change' && name && isDirectory(join(target.path, name))) {
                            return;
                        }
                        requestRestart();
                    }
                )
            );
            // The top level of the project root, never recursive, so
            // node_modules/ and .build/ never trigger anything. It catches:
            // - burger.build.*: not imported at runtime but drives builds.
            //   Watched through its folder because an editor that saves by
            //   renaming a new file over it ends a watch on the file itself.
            // - ecosystem/ created later (`burger-api add` in another terminal).
            watchers.push(
                watch(projectRoot, (_event, name) => {
                    if (name === 'burger.build.ts' || name === 'burger.build.js') {
                        requestRestart();
                    } else if (
                        name === 'ecosystem' &&
                        !watchingEcosystem &&
                        existsSync(ecosystemDir)
                    ) {
                        watchingEcosystem = true;
                        watchers.push(
                            watch(ecosystemDir, { recursive: true }, () => {
                                requestRestart();
                            })
                        );
                    }
                })
            );

            for (;;) {
                const exitCode = await proc.exited;
                if (shuttingDown) break;
                if (restarting) {
                    restarting = false;
                    await waitForPortFree(Number(port));
                    if (shuttingDown) break;
                    proc = spawnServer();
                    continue;
                }
                // Exited on its own — startup error or crash. Keep watching
                // so saving the fix brings the server back without a rerun.
                const reason =
                    Date.now() - startedAt < STARTUP_FAILURE_MS ? 'startup' : 'crash';
                if (reason === 'startup') {
                    logError(`Server failed to start (exit code ${exitCode}).`);
                } else {
                    logError(`Server crashed (exit code ${exitCode}).`);
                }
                devLog.flush();
                writeDevState(projectRoot, {
                    port: Number(port),
                    entry: file,
                    status: 'crashed',
                    lastExit: { code: exitCode, at: new Date().toISOString(), reason },
                });
                dim(
                    'Waiting for file changes before restarting (fix the error and save, or press Ctrl+C)...'
                );
                await new Promise<void>((wake) => (wakeAfterCrash = wake));
                if (shuttingDown) break;
                await waitForPortFree(Number(port));
                proc = spawnServer();
            }
        } catch (err) {
            for (const active of watchers) active.close();
            logError(
                err instanceof Error ? err.message : 'Failed to start server'
            );
            process.exit(1);
        }
    });
