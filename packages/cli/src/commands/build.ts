/**
 * Build commands — `build` bundles to .build/bundle/ and `build:exec`
 * compiles to .build/executable/. Both use build-time (AOT) route
 * discovery, with no filesystem scanning at runtime.
 */

import { Command } from 'commander';
import { existsSync } from 'fs';
import { resolve } from 'path';
import { pathToFileURL } from 'url';
import type { Spinner } from '../utils/logger';
import {
    spinner,
    success,
    error as logError,
    info,
    newline,
    formatSize,
    dim,
    warning,
} from '../utils/logger';
import {
    runVirtualEntryBuild,
    type VirtualBuildResult,
} from '../utils/build/pipeline';
import {
    assertNodeServerInstalled,
    clearBuildDir,
    getProjectName,
    resolveEntryFile,
} from '../utils/build/project';
import { ensureAppDirEnv } from '../utils/scanner';
import { VALID_TARGETS } from '../utils/config';
import type { RuntimeTarget } from '../types/index';

/**
 * The path Bun actually emits for a compiled build. On Windows (or when
 * cross-compiling to a Windows target) Bun appends `.exe` to an outfile that
 * does not already end in it, so the printed path, the measured size and the
 * `Run:` line must use this resolved path.
 */
export function resolveCompiledOutfile(
    outfile: string,
    target: string | undefined
): string {
    const isWindows =
        target?.includes('windows') ||
        (!target && process.platform === 'win32');
    if (isWindows && !outfile.toLowerCase().endsWith('.exe')) {
        return `${outfile}.exe`;
    }
    return outfile;
}

/** Where each target's bundle lands by default, absent an explicit `--outfile`. */
function defaultOutfile(
    target: RuntimeTarget,
    compile: boolean,
    cwd: string
): string {
    if (compile) {
        const projectName = getProjectName(cwd);
        return process.platform === 'win32'
            ? `.build/executable/${projectName}.exe`
            : `.build/executable/${projectName}`;
    }
    if (target === 'vercel') {
        // Vercel's zero-config detection requires the entry at this path.
        return 'api/index.ts';
    }
    if (target === 'cloudflare' || target === 'deno') {
        return `.build/${target}/index.ts`;
    }
    return '.build/bundle/app.js';
}

/**
 * Validate a target value. `where` distinguishes the `--target` flag from a
 * `burger.build.*` entry so the error points at the file the user must edit.
 */
function validatePlatformTarget(
    raw: string | undefined,
    where?: string
): RuntimeTarget {
    if (!raw) return 'bun';
    if ((VALID_TARGETS as string[]).includes(raw)) return raw as RuntimeTarget;
    logError(
        where
            ? `Unknown target "${raw}" in ${where}. Valid targets: ${VALID_TARGETS.join(', ')}.`
            : `Unknown --target "${raw}". Valid targets: ${VALID_TARGETS.join(', ')} (or "browser" to bundle client-side code as-is).`
    );
    process.exit(1);
}

const BUILD_CONFIG_FILES = ['burger.build.ts', 'burger.build.js'];

/**
 * Read `target` straight from `burger.build.*`. `resolveBuildConfig` silently
 * falls back to the default for an invalid value, but a build must fail loud
 * instead of quietly producing the wrong platform's output.
 */
async function readConfiguredTarget(
    cwd: string
): Promise<{ file: string; target: unknown } | undefined> {
    for (const name of BUILD_CONFIG_FILES) {
        const file = resolve(cwd, name);
        if (!existsSync(file)) continue;
        try {
            const mod = await import(pathToFileURL(file).href);
            const config = mod.default ?? mod;
            if (!config || typeof config !== 'object') return undefined;
            return {
                file: name,
                target: (config as { target?: unknown }).target,
            };
        } catch {
            // resolveBuildConfig reports unloadable configs; use the default.
            return undefined;
        }
    }
    return undefined;
}

/**
 * Resolve the deployment target: `--target`, then `burger.build.*`'s
 * `target`, then `bun`.
 */
async function resolvePlatformTarget(
    cwd: string,
    flagTarget: string | undefined
): Promise<RuntimeTarget> {
    if (flagTarget) return validatePlatformTarget(flagTarget);
    const configured = await readConfiguredTarget(cwd);
    if (configured?.target === undefined || configured.target === null) {
        return 'bun';
    }
    return validatePlatformTarget(
        String(configured.target),
        configured.file
    );
}

function ensureEntryFileExists(cwd: string, file: string): void {
    const entryPath = resolve(cwd, file);
    if (!existsSync(entryPath)) {
        logError(`Entry file not found: ${file}`);
        info('Make sure you are in the project directory.');
        process.exit(1);
    }
    // Entry-relative path fallback for scan dirs (apiDir/pageDir/wsDir),
    // matching what `burger-api dev` provides at runtime.
    ensureAppDirEnv(file);
}

async function runBuildWithSpinner(params: {
    file: string;
    cwd: string;
    spinMessage: string;
    failMessage: string;
    buildOptions: Parameters<typeof runVirtualEntryBuild>[0];
    onBeforeBuild?: (spin: Spinner) => void;
    onSuccess: (result: VirtualBuildResult, spin: Spinner) => void;
}): Promise<void> {
    ensureEntryFileExists(params.cwd, params.file);
    const spin = spinner(params.spinMessage);
    try {
        info('Build-time route discovery enabled.');
        params.onBeforeBuild?.(spin);
        const result = await runVirtualEntryBuild(params.buildOptions);
        if (!result.success) {
            spin.stop(params.failMessage, true);
            logError(
                'Bun.build failed. Check that api/page directories and route files are valid.'
            );
            process.exit(1);
        }
        params.onSuccess(result, spin);
    } catch (err) {
        spin.stop(params.failMessage, true);
        logError(err instanceof Error ? err.message : 'Unknown error');
        process.exit(1);
    }
}

/**
 * Options for the `build` command.
 */
interface BuildCommandOptions {
    outfile?: string;
    minify?: boolean;
    sourcemap?: string;
    target?: string;
    compile?: boolean;
    bytecode?: boolean;
    trim?: boolean;
    aot?: boolean;
    /** false with --no-bun-check */
    bunCheck?: boolean;
}

/**
 * Options for the `build:exec` command.
 */
interface BuildExecutableOptions {
    outfile?: string;
    target?: string;
    minify: boolean;
    bytecode: boolean;
    trim?: boolean;
    aot?: boolean;
}

const TRIM_HELP =
    'Leave unused Bun and Node.js APIs out of the executable (smaller file, Bun 1.5+)';
const AOT_HELP =
    'Experimental: compile to machine code at build time (Bun 1.5+, current platform only)';

/** First Bun version with `compile.trim` and `compile.aot`. */
const MIN_BUN_TRIM_AOT = '1.5.0';

/**
 * Older Bun versions ignore `trim` and `aot` without a word, so the build
 * would succeed but give a normal executable. Returns the problem, if any.
 */
export function trimAotProblem(
    options: { trim?: boolean; aot?: boolean },
    bunVersion: string = Bun.version
): string | undefined {
    const flag = options.aot ? '--aot' : options.trim ? '--trim' : undefined;
    if (!flag || Bun.semver.order(bunVersion, MIN_BUN_TRIM_AOT) >= 0) {
        return undefined;
    }
    return `${flag} needs Bun ${MIN_BUN_TRIM_AOT} or newer (you have ${bunVersion}). Run: bun upgrade`;
}

function exitOnTrimAotProblem(options: { trim?: boolean; aot?: boolean }): void {
    const problem = trimAotProblem(options);
    if (!problem) return;
    logError(problem);
    process.exit(1);
}

/**
 * `burger-api build <file>`
 *
 * Bundles the project into .build/bundle/ using AOT route discovery.
 * API-only projects produce a self-contained `app.js`; projects with HTML
 * pages also get flat index.html / style-[hash].css / app-[hash].js assets,
 * so deploy the whole directory.
 */
export const buildCommand = new Command('build')
    .description('Build your project for a deployment target')
    .argument(
        '[file]',
        'Entry file (default: src/index.ts|js|mjs); its Burger options are kept, routes come from burger.build.ts'
    )
    .option(
        '--outfile <path>',
        'Output path (default depends on --target, see docs/cli/build)'
    )
    .option('--minify', 'Minify the output (bun/node targets only)')
    .option(
        '--sourcemap <type>',
        'Generate sourcemaps: inline, linked or none (bun and node targets only)'
    )
    .option(
        '--target <platform>',
        `Deployment target: ${VALID_TARGETS.join(', ')} (default: bun), or browser (bundle client-side code as-is)`
    )
    .option(
        '--compile',
        'Compile to a standalone executable instead of bundling (bun target only)'
    )
    .option('--no-bytecode', 'Disable bytecode compilation (--compile only)')
    .option('--trim', `${TRIM_HELP} (--compile only)`)
    .option('--aot', `${AOT_HELP} (--compile only)`)
    .option(
        '--no-bun-check',
        'Skip the Bun-only API scan for portable targets (cloudflare, deno, vercel, node)'
    )
    .action(async (fileArg: string | undefined, options: BuildCommandOptions) => {
        const cwd = process.cwd();
        const file = resolveEntryFile(fileArg, cwd);
        const isBrowserPassthrough = options.target === 'browser';
        // A client-side passthrough stays a plain Bun-style bundle; only a
        // deployment build consults burger.build.*'s target.
        const platformTarget = isBrowserPassthrough
            ? ('bun' as RuntimeTarget)
            : await resolvePlatformTarget(cwd, options.target);

        if (options.compile && platformTarget !== 'bun') {
            logError(
                `--compile only supports --target=bun (resolved target: ${platformTarget}). ` +
                    'Compiling to a standalone binary is Bun-only.'
            );
            process.exit(1);
        }
        if (options.compile && isBrowserPassthrough) {
            logError('--compile cannot be combined with --target=browser.');
            process.exit(1);
        }

        if ((options.trim || options.aot) && !options.compile) {
            logError(
                `${options.aot ? '--aot' : '--trim'} only works together with --compile.`
            );
            process.exit(1);
        }
        exitOnTrimAotProblem(options);

        const outfile =
            options.outfile ??
            defaultOutfile(platformTarget, Boolean(options.compile), cwd);

        // Fail before the output folder is cleared: a missing node-server
        // package must not destroy the previous production build.
        if (platformTarget === 'node') {
            try {
                assertNodeServerInstalled(cwd);
            } catch (err) {
                logError(err instanceof Error ? err.message : String(err));
                process.exit(1);
            }
        }

        // bun and node builds share the default .build/bundle/ — clear it so
        // stale pages/chunks from an earlier build never ship. Only the
        // default location: a custom --outfile directory may hold anything.
        if (!options.outfile && !options.compile && !isBrowserPassthrough &&
            (platformTarget === 'bun' || platformTarget === 'node')) {
            try {
                clearBuildDir(resolve(cwd, '.build', 'bundle'));
            } catch (err) {
                logError(err instanceof Error ? err.message : String(err));
                process.exit(1);
            }
        }

        await runBuildWithSpinner({
            file,
            cwd,
            spinMessage: options.compile
                ? 'Compiling to executable...'
                : 'Building project...',
            failMessage: options.compile ? 'Compilation failed' : 'Build failed',
            buildOptions: {
                cwd,
                entryFile: file,
                outfile,
                target: isBrowserPassthrough ? 'browser' : undefined,
                platformTarget,
                minify: options.minify,
                sourcemap: options.sourcemap,
                compile: options.compile,
                bytecode: options.bytecode !== false,
                trim: options.trim,
                aot: options.aot,
                bunCheck: options.bunCheck,
            },
            onBeforeBuild: (spin) => {
                if (options.compile) {
                    spin.update('Compiling... (this may take a minute)');
                }
            },
            onSuccess: (result, spin) => {
                if (options.compile) {
                    const emitted = resolveCompiledOutfile(outfile, undefined);
                    const size = existsSync(emitted)
                        ? Bun.file(emitted).size
                        : (result.outputs[0]?.size ?? 0);
                    spin.stop('Compilation completed successfully!');
                    newline();
                    success(`Executable: ${emitted}`);
                    if (size > 0) info(`Size: ${formatSize(size)}`);
                    newline();
                    info(
                        'Standalone binary. Copy it anywhere, no Bun needed on the target.'
                    );
                    newline();
                    if (process.platform !== 'win32') {
                        dim(`Make executable: chmod +x ${emitted}`);
                        dim(`Run: ./${emitted}`);
                    } else {
                        dim(`Run: ${emitted}`);
                    }
                    newline();
                    return;
                }

                spin.stop('Build completed successfully!');
                newline();
                const size = existsSync(outfile) ? Bun.file(outfile).size : 0;
                success(`Output: ${outfile}${size ? ` (${formatSize(size)})` : ''}`);
                newline();

                if (platformTarget === 'cloudflare') {
                    info('Cloudflare Workers: wrangler bundles it, not this CLI.');
                    dim(`Run: wrangler dev`);
                    dim(`Deploy: wrangler deploy`);
                } else if (platformTarget === 'deno') {
                    info('Deno: deno bundles it, not this CLI.');
                    dim(`Run: deno serve --port 4000 ${outfile}`);
                } else if (platformTarget === 'vercel') {
                    info('Vercel: vercel bundles it, not this CLI.');
                    dim('Deploy: vercel deploy');
                } else if (platformTarget === 'node') {
                    info(`Node.js: one self-contained file (${bundleContents(result)}).`);
                    if (result.hasDynamicPages) {
                        warning(
                            'Dynamic [param] pages need Bun. Under Node they return 404; static pages work.'
                        );
                    }
                    dim(`Run: node ${outfile}`);
                } else {
                    info(`Bundle: one self-contained file (${bundleContents(result)}).`);
                    dim(`Run anywhere: bun ${outfile}`);
                }
                newline();
            },
        });
    });

/** What a bundle holds, for the build summary. */
function bundleContents(result: {
    hasApi: boolean;
    hasPages: boolean;
    hasWs: boolean;
}): string {
    const parts: string[] = [];
    if (result.hasApi) parts.push('API routes');
    if (result.hasPages) parts.push('pages and assets');
    if (result.hasWs) parts.push('WebSocket routes');
    return parts.join(', ');
}

/**
 * `burger-api build:exec <file>`
 *
 * Compiles the project into a standalone binary in .build/executable/ with
 * all routes, pages, and assets embedded. No Bun installation is required
 * on the target.
 */
export const buildExecutableCommand = new Command('build:exec')
    .description(
        'Compile your project to a standalone executable in .build/executable/'
    )
    .argument(
        '[file]',
        'Entry file (default: src/index.ts|js|mjs); its Burger options are kept, routes come from burger.build.ts'
    )
    .option('--outfile <path>', 'Output executable path')
    .option(
        '--target <platform>',
        'Target platform (bun-windows-x64, bun-linux-x64, bun-darwin-arm64)'
    )
    .option('--no-minify', 'Do not minify the output (minified by default)')
    .option('--no-bytecode', 'Disable bytecode compilation')
    .option('--trim', TRIM_HELP)
    .option('--aot', AOT_HELP)
    .action(async (fileArg: string | undefined, options: BuildExecutableOptions) => {
        const cwd = process.cwd();
        exitOnTrimAotProblem(options);
        const file = resolveEntryFile(fileArg, cwd);
        let outfile = options.outfile;
        if (!outfile) {
            const projectName = getProjectName(cwd);
            const isWindows =
                options.target?.includes('windows') ||
                (!options.target && process.platform === 'win32');
            outfile = isWindows
                ? `.build/executable/${projectName}.exe`
                : `.build/executable/${projectName}`;
        }
        const outfileFinal = outfile;

        await runBuildWithSpinner({
            file,
            cwd,
            spinMessage: 'Compiling to executable...',
            failMessage: 'Compilation failed',
            buildOptions: {
                cwd,
                entryFile: file,
                outfile,
                target: options.target,
                minify: options.minify,
                bytecode: options.bytecode !== false,
                trim: options.trim,
                aot: options.aot,
                compile: true,
            },
            onBeforeBuild: (spin) =>
                spin.update('Compiling... (this may take a minute)'),
            onSuccess: (result, spin) => {
                const emitted = resolveCompiledOutfile(
                    outfileFinal,
                    options.target
                );
                const size = existsSync(emitted)
                    ? Bun.file(emitted).size
                    : (result.outputs[0]?.size ?? 0);
                spin.stop('Compilation completed successfully!');
                newline();
                success(`Executable: ${emitted}`);
                if (size > 0) info(`Size: ${formatSize(size)}`);
                newline();
                info(
                    'Standalone binary. Copy it anywhere, no Bun needed on the target.'
                );
                dim(
                    'All routes, pages, and assets are embedded inside the binary.'
                );
                newline();
                if (process.platform !== 'win32') {
                    dim(`Make executable: chmod +x ${emitted}`);
                    dim(`Run: ./${emitted}`);
                } else {
                    dim(`Run: ${emitted}`);
                }
                newline();
            },
        });
    });
