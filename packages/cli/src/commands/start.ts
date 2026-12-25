/** Start command — runs the app in production mode (no hot reload). */

import { Command } from 'commander';
import { existsSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import {
    DEFAULT_ENTRY_FILES,
    validatePort,
} from '../utils/build/project';
import { installChildSignalHandlers } from '../utils/child-signals';
import {
    error as logError,
    info,
    newline,
    highlight,
    dim,
    warning,
} from '../utils/logger';

interface StartCommandOptions {
    port?: string;
    file?: string;
}

const BUNDLE = '.build/bundle/app.js';

/**
 * Resolve the production entry file.
 * Priority: --file flag → .build/bundle/app.js → src/index.ts|js|mjs
 */
export function resolveStartEntry(fileFlag: string | undefined): string {
    if (fileFlag) return fileFlag;
    if (existsSync(BUNDLE)) return BUNDLE;
    return DEFAULT_ENTRY_FILES.find((f) => existsSync(f)) ?? 'src/index.ts';
}

/** Newest modification time (ms) of any file under `dir`, or 0. */
export function newestMtime(dir: string): number {
    let newest = 0;
    let entries;
    try {
        entries = readdirSync(dir, { withFileTypes: true });
    } catch {
        return 0;
    }
    for (const entry of entries) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name === 'node_modules') continue;
            newest = Math.max(newest, newestMtime(full));
        } else if (entry.isFile()) {
            newest = Math.max(newest, statSync(full).mtimeMs);
        }
    }
    return newest;
}

/** Newest modification time (ms) of anything the build reads, or 0. */
export function newestSourceMtime(): number {
    let newest = Math.max(newestMtime('src'), newestMtime('ecosystem'));
    for (const ext of ['.ts', '.js', '.mjs']) {
        const file = `burger.build${ext}`;
        if (existsSync(file)) newest = Math.max(newest, statSync(file).mtimeMs);
    }
    return newest;
}

/** `burger-api start` — production server (no hot reload). */
export const startCommand = new Command('start')
    .description('Start production server (no hot reload)')
    .option(
        '-p, --port <port>',
        'Port to run the server on (default: $PORT or 4000)'
    )
    .option(
        '-f, --file <file>',
        'Entry file (default: .build/bundle/app.js if built, else src/index.ts|js|mjs)'
    )
    .action(async (options: StartCommandOptions) => {
        const file = resolveStartEntry(options.file);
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
            info(
                file === '.build/bundle/app.js'
                    ? 'Run "burger-api build" first to create the production bundle.'
                    : 'Make sure you are in the project directory.'
            );
            process.exit(1);
        }

        newline();
        info(
            `Starting production server on ${highlight(`http://localhost:${port}`)}`
        );
        if (file === BUNDLE) {
            info(`Entry: ${file} (production build)`);
            if (newestSourceMtime() > statSync(BUNDLE).mtimeMs) {
                warning(
                    'The build is older than your source files (src/, ecosystem/ or burger.build.ts). Run "burger-api build" to include recent changes.'
                );
            }
        } else {
            warning(
                `No production build found, running ${file} from source. Run "burger-api build" first for production.`
            );
        }
        info('Press Ctrl+C to stop');
        dim('No hot reload (production mode)');
        newline();

        try {
            const proc = Bun.spawn(['bun', file], {
                stdout: 'inherit',
                stderr: 'inherit',
                stdin: 'inherit',
                env: {
                    ...process.env,
                    PORT: port,
                    NODE_ENV: 'production',
                },
            });

            let stopping = false;
            installChildSignalHandlers({
                getChild: () => proc,
                // Longer than the app's own graceful shutdown (10 s for requests,
                // 10 s for services by default), so it is never cut short.
                timeoutMs: 30_000,
                onSignal: () => {
                    stopping = true;
                    newline();
                    info('Shutting down server...');
                },
            });

            const exitCode = await proc.exited;
            // The helper owns the exit (128 + signal) after a signal.
            if (stopping) return;
            if (exitCode !== 0) {
                logError('Server stopped unexpectedly');
                process.exit(exitCode);
            }
        } catch (err) {
            logError(
                err instanceof Error ? err.message : 'Failed to start server'
            );
            process.exit(1);
        }
    });
