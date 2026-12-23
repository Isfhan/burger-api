import { compareEntryAndBuildConfig, resolveBuildConfig } from '../config';
import { warning } from '../logger';
import {
    scanApiRoutes,
    scanAssetRoutes,
    scanPageRoutes,
    scanWebSocketRoutes,
} from '../scanner';
import {
    generateVirtualEntrySource,
    type AppConventionPaths,
} from '../virtual-entry';
import { createBunBuildOptions, runBunBuildOrThrow } from './bun';
import {
    cleanupVirtualEntry,
    finalizeBuildOutputs,
    prepareVirtualEntry,
} from './entry';
import { scaffoldPlatformConfig } from './platform-config';
import { assertNodeServerInstalled, clearBuildDir } from './project';
import {
    cleanupEntryOptionsModule,
    prepareEntryOptionsModule,
} from '../entry-options';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { basename, dirname, join, relative, resolve } from 'path';
import {
    RUNTIME_CAPABILITIES,
    type RuntimeTarget,
    type BuildConfig,
} from '../../types/index';

/** Import specifiers in any form: static, side-effect, export-from, dynamic. */
const IMPORT_SPECIFIER_PATTERN =
    /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])([^'"\n]+)\2/g;

/**
 * Rewrite absolute imports — and, with `sourceDir`, relative ones written
 * for that directory — to be relative to `outDir`: portable entries are
 * bundled later, possibly on another machine, so they must not embed this
 * machine's paths. Bare package specifiers (`burger-api`) are untouched.
 *
 * Specifiers come from `scanImports`, so both quote styles, `export ... from`
 * and dynamic `import('...')` are handled — not just `from '...'`.
 */
function rewriteImportsRelativeTo(
    source: string,
    outDir: string,
    sourceDir?: string
): string {
    const specifiers = new Set(
        new Bun.Transpiler({ loader: 'ts' })
            .scanImports(source)
            .map((i) => i.path)
    );
    return source.replace(
        IMPORT_SPECIFIER_PATTERN,
        (match, lead: string, quote: string, spec: string) => {
            if (!specifiers.has(spec)) return match;
            let abs: string | undefined;
            if (/^[A-Za-z]:\//.test(spec) || spec.startsWith('/')) abs = spec;
            else if (sourceDir && /^\.\.?\//.test(spec))
                abs = resolve(sourceDir, spec);
            if (!abs) return match;
            let rel = relative(outDir, abs).split('\\').join('/');
            if (!rel.startsWith('.')) rel = `./${rel}`;
            return `${lead}${quote}${rel}${quote}`;
        }
    );
}

/** Deploy targets whose bundle runs outside Bun (no Bun-only APIs). */
const PORTABLE_TARGETS: ReadonlySet<RuntimeTarget> = new Set([
    'cloudflare',
    'deno',
    'vercel',
    'node',
]);

/** Source dir options that must never resolve to the build's output folder. */
const SOURCE_DIR_OPTIONS = [
    ['apiDir', 'api'],
    ['pageDir', 'pages'],
    ['wsDir', 'websocket'],
] as const;

/** Windows paths are case-insensitive; compare them the same way. */
function samePath(a: string, b: string): boolean {
    return process.platform === 'win32'
        ? a.toLowerCase() === b.toLowerCase()
        : a === b;
}

/**
 * `--target=vercel` writes `api/index.ts` at the project root. When a source
 * folder resolves to that same directory, every later scan (`inspect`,
 * `build`, `dev`) reads the build output instead of the sources and the
 * routes vanish. Refuse to write rather than break the project.
 */
function assertVercelOutputDoesNotShadowSources(
    cwd: string,
    outfile: string,
    config: BuildConfig
): void {
    const outPath = resolve(cwd, outfile);
    const outFolder = dirname(outPath);
    for (const [option, suggestion] of SOURCE_DIR_OPTIONS) {
        const dir = config[option];
        if (!dir || !samePath(resolve(cwd, dir), outFolder)) continue;
        throw new Error(
            `Refusing to write the vercel entry to "${relative(cwd, outPath)
                .split('\\')
                .join('/')}": ${option} "${dir}" resolves to that same ` +
                'folder, so later scans (build, dev, inspect) would read the ' +
                'build output instead of your sources. ' +
                `Set ${option}: './src/${suggestion}' in burger.build.ts ` +
                '(or pass --outfile outside that folder).'
        );
    }
}

/** Files the Bun-only scan reads (source extensions only). */
const SOURCE_FILE_PATTERN = /\.(?:[cm]?[jt]s|tsx)$/;

/**
 * Blank out comments and string/template literal contents so that text such
 * as `// uses Bun.file` or `"Bun.serve is Bun-only"` is not mistaken for
 * real API usage. Template interpolations count as string content.
 */
function stripCommentsAndStrings(source: string): string {
    const out: string[] = [];
    let i = 0;
    while (i < source.length) {
        const ch = source[i]!;
        const next = i + 1 < source.length ? source[i + 1]! : '';
        if (ch === '/' && next === '/') {
            while (i < source.length && source[i] !== '\n') {
                out.push(' ');
                i++;
            }
            continue;
        }
        if (ch === '/' && next === '*') {
            while (
                i < source.length &&
                !(source[i] === '*' && source[i + 1] === '/')
            ) {
                out.push(' ');
                i++;
            }
            out.push(' ', ' ');
            i += 2;
            continue;
        }
        if (ch === "'" || ch === '"' || ch === '`') {
            out.push(' ');
            i++;
            while (i < source.length && source[i] !== ch) {
                if (source[i] === '\\') {
                    out.push(' ');
                    i++;
                }
                out.push(' ');
                i++;
            }
            out.push(' ');
            i++;
            continue;
        }
        out.push(ch);
        i++;
    }
    return out.join('');
}

/**
 * Finds user source files that reach Bun-only APIs: `bun` / `bun:*` imports,
 * the `Bun.` global, or Bun's pub/sub (`ctx.publish()`, `ws.publish()`,
 * `server.publish()`). Portable targets (Cloudflare, Deno, Vercel, Node)
 * cannot run them, so the build warns once and continues instead of letting
 * the deploy-time bundler fail with a bare resolution error.
 *
 * Matches run against comment/string-stripped source. A `typeof Bun` check
 * only makes that file's `Bun.` uses portable — imports and publish calls
 * still flag it. Local relative imports are followed, so a helper such as
 * `src/db.ts` imported by `src/providers.ts` is checked too.
 */
function findBunOnlyFiles(files: Array<string | undefined>): string[] {
    const scanner = new Bun.Transpiler({ loader: 'ts' });
    const flagged = new Set<string>();
    const seen = new Set<string>();
    const queue = files.filter((f): f is string => Boolean(f));
    while (queue.length > 0) {
        const file = queue.pop()!;
        if (seen.has(file) || !SOURCE_FILE_PATTERN.test(file)) continue;
        seen.add(file);
        let source: string;
        try {
            source = readFileSync(file, 'utf-8');
        } catch {
            // Missing optional file: the build itself will fail loud if needed.
            continue;
        }
        try {
            const imports = scanner.scanImports(source);
            const code = stripCommentsAndStrings(source);
            if (
                // `typeof Bun` means the file feature-checks Bun and falls
                // back, so its `Bun.` uses are portable.
                (/\bBun\s*\./.test(code) && !/typeof\s+Bun\b/.test(code)) ||
                // ctx.publish()/ws.publish()/server.publish() are Bun's
                // built-in pub/sub. Other `.publish(` receivers are not.
                /\b(?:ctx|ws|server)\s*\.\s*publish\s*\(/.test(code) ||
                imports.some(
                    (i) => i.path === 'bun' || i.path.startsWith('bun:')
                )
            ) {
                flagged.add(file);
            }
            for (const i of imports) {
                if (!i.path.startsWith('.')) continue;
                const local = resolveLocalImport(dirname(file), i.path);
                if (local) queue.push(local);
            }
        } catch {
            // Unparseable file: the target bundler reports it with more context.
        }
    }
    return [...flagged];
}

/** Resolves `./db` / `./db.ts` / `./lib` (index file) to a source file path. */
function resolveLocalImport(fromDir: string, spec: string): string | undefined {
    const base = resolve(fromDir, spec);
    if (SOURCE_FILE_PATTERN.test(base) && existsSync(base)) return base;
    // `./db.js` written for ESM may point at `db.ts`.
    const stem = base.replace(/\.[cm]?js$/, '');
    for (const ext of ['.ts', '.tsx', '.js', '.mjs']) {
        if (existsSync(stem + ext)) return stem + ext;
    }
    for (const ext of ['.ts', '.js']) {
        const index = join(base, `index${ext}`);
        if (existsSync(index)) return index;
    }
    return undefined;
}

/**
 * Find app-level convention files next to the entry file: `hooks`,
 * `plugins`, `providers`, `openapi.config` with `.ts`, `.js` or `.mjs`.
 * Two variants of one file fail loud.
 */
export function scanAppConventions(
    appDir: string
): AppConventionPaths | undefined {
    const paths: AppConventionPaths = {};
    const find = (stem: string): string | undefined => {
        let found: string | undefined;
        for (const ext of ['.ts', '.js', '.mjs']) {
            const file = resolve(appDir, `${stem}${ext}`);
            if (!existsSync(file)) continue;
            if (found) {
                throw new Error(
                    `Conflicting convention files "${found}" and "${file}". Keep only one ${stem}.ts/.js/.mjs.`
                );
            }
            found = file;
        }
        return found?.split('\\').join('/');
    };
    paths.hooksPath = find('hooks');
    paths.pluginsPath = find('plugins');
    paths.providersPath = find('providers');
    paths.openapiConfigPath = find('openapi.config');
    return paths.hooksPath ||
        paths.pluginsPath ||
        paths.providersPath ||
        paths.openapiConfigPath
        ? paths
        : undefined;
}

export interface VirtualBuildResult {
    success: boolean;
    hasApi: boolean;
    hasPages: boolean;
    /** A `[param]` page: served by serve() on Bun only. */
    hasDynamicPages: boolean;
    hasWs: boolean;
    outputs: { path: string; size: number }[];
}

export async function runVirtualEntryBuild(options: {
    cwd: string;
    entryFile: string;
    outfile: string;
    /**
     * Raw Bun.build target passthrough: a compile OS/arch triple when
     * `compile` is true (`build:exec`'s `--target`), or `--target=browser`
     * for a client bundle. Most callers should leave this unset.
     */
    target?: string;
    /**
     * Deployment platform for `burger-api build --target`; defaults to
     * `burger.build.ts`'s `target`, then `'bun'`. Ignored when `compile` is
     * true — `--compile` only ever produces a Bun binary.
     */
    platformTarget?: RuntimeTarget;
    minify?: boolean;
    sourcemap?: string;
    compile?: boolean;
    bytecode?: boolean;
    /** Leave unused Bun and Node.js APIs out of the executable. */
    trim?: boolean;
    /** Compile to machine code at build time. */
    aot?: boolean;
    /**
     * Set false via `build --no-bun-check` to skip the portable-target scan
     * that warns about Bun-only APIs in user source.
     */
    bunCheck?: boolean;
}): Promise<VirtualBuildResult> {
    const config = await resolveBuildConfig(options.cwd);
    // dev/start read options from the entry file; the build reads
    // burger.build. Warn when the two disagree.
    for (const msg of compareEntryAndBuildConfig(
        options.cwd,
        options.entryFile,
        config
    )) {
        warning(msg);
    }
    const platformTarget: RuntimeTarget = options.compile
        ? 'bun'
        : (options.platformTarget ?? config.target ?? 'bun');
    // Checked before any scanning or writing: an output folder that shadows
    // the sources makes the scan itself see the wrong tree.
    if (platformTarget === 'vercel') {
        assertVercelOutputDoesNotShadowSources(
            options.cwd,
            options.outfile,
            config
        );
    }
    const entryOptions = prepareEntryOptionsModule({
        cwd: options.cwd,
        entryFile: options.entryFile,
    });

    // Everything that follows reads or writes build outputs — the temp
    // entry-options module must be removed on every exit path, including a
    // route scan that throws (route.ts + route.js) or an asset read failure.
    try {
        const [apiEntries, pageEntries, wsEntries, assetEntries] =
            await Promise.all([
                scanApiRoutes(options.cwd, config.apiDir, config.apiPrefix),
                scanPageRoutes(options.cwd, config.pageDir, config.pagePrefix),
                scanWebSocketRoutes(options.cwd, config.wsDir ?? ''),
                scanAssetRoutes(
                    options.cwd,
                    config.pageDir,
                    config.pagePrefix
                ),
            ]);

        if (
            apiEntries.length === 0 &&
            pageEntries.length === 0 &&
            wsEntries.length === 0
        ) {
            throw new Error(
                `No routes found. Ensure ${config.apiDir}, ${config.pageDir} ` +
                    `or ${config.wsDir} exist and contain route.ts files, ` +
                    `page files, or ws.ts files.`
            );
        }

        if (
            wsEntries.length > 0 &&
            !RUNTIME_CAPABILITIES[platformTarget].websocket
        ) {
            throw new Error(
                `--target=${platformTarget} does not support WebSocket routes, ` +
                    `but ${wsEntries.length} ${wsEntries.length === 1 ? 'was' : 'were'} found under ${config.wsDir}. ` +
                    'This platform has no persistent-connection model for ' +
                    'WebSocket upgrades. See the compatibility docs for what ' +
                    'each runtime supports.'
            );
        }

        // Also checked by `build` before it clears the output folder; kept
        // here so direct callers of this pipeline fail the same way.
        if (platformTarget === 'node') {
            assertNodeServerInstalled(options.cwd);
        }

        const appConventions: AppConventionPaths | undefined =
            scanAppConventions(
                dirname(resolve(options.cwd, options.entryFile))
            );

        // Portable targets run no Bun.build here; Bun-only user code would
        // only fail later in the target's own bundler. Warn once, continue.
        if (
            PORTABLE_TARGETS.has(platformTarget) &&
            options.bunCheck !== false
        ) {
            const bunOnly = findBunOnlyFiles([
                resolve(options.cwd, options.entryFile),
                ...apiEntries.flatMap((e) => [
                    e.importPath,
                    e.hooksPath,
                    e.schemaPath,
                    e.openapiPath,
                    e.configPath,
                ]),
                ...wsEntries.flatMap((e) => [
                    e.importPath,
                    e.hooksPath,
                    e.configPath,
                ]),
                ...pageEntries.map((e) => e.importPath),
                appConventions?.hooksPath,
                appConventions?.pluginsPath,
                appConventions?.providersPath,
                appConventions?.openapiConfigPath,
            ]);
            if (bunOnly.length > 0) {
                warning(
                    `Bun-only APIs found for the "${platformTarget}" target, ` +
                        'which has no Bun runtime globals. Remove `bun`/`bun:*` ' +
                        'imports, `Bun.` usage, and `ctx.publish()`/`ws.publish()`/' +
                        '`server.publish()` calls (Bun pub/sub). A `typeof Bun` ' +
                        "check makes a file's `Bun.` uses portable, but not its " +
                        'imports or publish calls. From: ' +
                        bunOnly
                            .map((f) =>
                                relative(options.cwd, f).split('\\').join('/')
                            )
                            .join(', ')
                );
            }
        }

        const source = generateVirtualEntrySource(
            config,
            apiEntries,
            pageEntries,
            entryOptions.importPath,
            appConventions,
            wsEntries,
            assetEntries,
            // `--target=browser` bundles client code — never inject the Bun
            // adapter. Everything else follows the deploy target (bun gets it).
            options.target === 'browser' ? false : undefined,
            platformTarget
        );
        const hasApi = apiEntries.length > 0;
        const hasPages = pageEntries.length > 0;
        const hasDynamicPages = pageEntries.some((e) =>
            e.routePath.includes(':')
        );
        const hasWs = wsEntries.length > 0;

        if (
            platformTarget === 'cloudflare' ||
            platformTarget === 'deno' ||
            platformTarget === 'vercel'
        ) {
            // No Bun.build here: wrangler/deno/vercel bundle the portable
            // source later, in a separate process, so nothing written here
            // may be a transient temp file — including the entry-options
            // module the outer `finally` deletes.
            const outPath = resolve(options.cwd, options.outfile);
            const portableOutDir = dirname(outPath);
            // Clear `.build/**` first so an earlier build's files never ship
            // with the new entry; a custom --outfile dir may hold user files.
            const relOutDir = relative(options.cwd, portableOutDir)
                .split('\\')
                .join('/');
            if (relOutDir === '.build' || relOutDir.startsWith('.build/')) {
                clearBuildDir(portableOutDir);
            }
            mkdirSync(portableOutDir, { recursive: true });

            let finalSource = source;
            if (
                entryOptions.tempFilePath &&
                existsSync(entryOptions.tempFilePath)
            ) {
                const optionsDest = resolve(
                    portableOutDir,
                    basename(entryOptions.tempFilePath)
                );
                // The options module carries the entry's prelude; its
                // relative imports were written for `src/` — re-point them.
                writeFileSync(
                    optionsDest,
                    rewriteImportsRelativeTo(
                        readFileSync(entryOptions.tempFilePath, 'utf-8'),
                        portableOutDir,
                        dirname(entryOptions.tempFilePath)
                    ),
                    'utf-8'
                );
                finalSource = finalSource.replace(
                    entryOptions.importPath!,
                    `./${basename(entryOptions.tempFilePath)}`
                );
            }
            finalSource = rewriteImportsRelativeTo(finalSource, portableOutDir);

            writeFileSync(outPath, finalSource, 'utf-8');
            scaffoldPlatformConfig(options.cwd, platformTarget, options.outfile);
            return {
                success: true,
                hasApi,
                hasPages,
                hasDynamicPages,
                hasWs,
                outputs: [
                    {
                        path: outPath,
                        size: Buffer.byteLength(finalSource, 'utf-8'),
                    },
                ],
            };
        }

        const { outDir, virtualPath, virtualSourcePath } = prepareVirtualEntry(
            {
                cwd: options.cwd,
                outfile: options.outfile,
                pageDir: config.pageDir,
                source,
                hasPages,
            }
        );

        try {
            const buildOptions = createBunBuildOptions({
                entryPath: virtualPath,
                outDir,
                cwd: options.cwd,
                outfile: options.outfile,
                // `compile` (build:exec) uses `options.target` as a Bun
                // compile OS/arch triple (e.g. 'bun-windows-x64') and stays
                // undefined when unset (Bun then targets the current
                // platform). Otherwise derive the Bun.build `target` from the
                // deployment platform.
                target: options.compile
                    ? options.target
                    : (options.target ??
                      (platformTarget === 'node' ? 'node' : 'bun')),
                minify: options.minify,
                sourcemap: options.sourcemap,
                compile: options.compile,
                bytecode: options.bytecode,
                trim: options.trim,
                aot: options.aot,
            });

            const result = await runBunBuildOrThrow(buildOptions);
            const outputs = await finalizeBuildOutputs({
                result,
                cwd: options.cwd,
                outfile: options.outfile,
                outDir,
                compile: options.compile,
            });
            return {
                success: result.success ?? false,
                hasApi,
                hasPages,
                hasDynamicPages,
                hasWs,
                outputs,
            };
        } finally {
            cleanupVirtualEntry(virtualSourcePath);
        }
    } finally {
        cleanupEntryOptionsModule(entryOptions.tempFilePath);
    }
}
